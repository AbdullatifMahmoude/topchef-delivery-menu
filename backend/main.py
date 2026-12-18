import os
import secrets
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

import httpx
from fastapi import Depends, FastAPI, HTTPException, Query, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, PlainTextResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from sqlalchemy.engine import Engine

from .assignments import (
    ORDER_FIELDS,
    ORDER_LIST_FIELDS,
    Availability,
    Text,
    order_response,
    utc_now,
)
from .captain_data import CaptainProfile, Destination, get_destination, get_profile, save_destination, save_profile
from .logfire_setup import configure_logfire
from .registration import registration_engine, registration_router
from .restaurant import Restaurant, restaurant_order_id, restaurant_url
from .store import connection, database_path, initialize, password_matches, token_hash

bearer = HTTPBearer(auto_error=False)
SESSION_SECONDS = 8 * 60 * 60
PROFILE_FIELDS = "id, username, name, branch, vehicle, availability"
ROBOTS_HEADER = {"X-Robots-Tag": "noindex, nofollow, noarchive"}


class Login(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str = Field(min_length=1, max_length=200)
    password: str = Field(min_length=1, max_length=256)


class StatusChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    availability: Availability


class AttemptAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    attempt: int | None = Field(default=None, strict=True, ge=1)


class DeliveryConfirmation(AttemptAction):
    cash_collected: StrictBool = False


class RemittanceAmount(BaseModel):
    model_config = ConfigDict(extra="forbid")
    amount_piastres: int = Field(strict=True, gt=0, le=999_999_999_999)


class RemittanceCreate(RemittanceAmount):
    request_key: UUID


class RemittanceEdit(RemittanceAmount):
    version: int = Field(strict=True, ge=1)


class FailedDelivery(AttemptAction):
    reason: Text


def unauthorized() -> HTTPException:
    return HTTPException(401, "Authentication required or invalid credentials", {"WWW-Authenticate": "Bearer"})


def assigned_order(db, captain_id: int, order_id: str):
    row = db.execute(
        f"SELECT {ORDER_FIELDS} FROM assignments LEFT JOIN failed_deliveries USING (order_id) "
        "WHERE order_id = ? AND captain_id = ?",
        (order_id, captain_id),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Order not found")
    return row


def create_app(
    path: Path | None = None, *, restaurant_base: str | None = None, transport=None, registration_db: Engine | None = None,
) -> FastAPI:
    db_path = path if path is not None else database_path()
    base = restaurant_base if restaurant_base is not None else os.getenv("DELIVERY_RESTAURANT_URL")
    upstream = Restaurant(httpx.Client(base_url=restaurant_url(base), transport=transport, timeout=8)) if base else None
    registration_db = registration_db if registration_db is not None else registration_engine()

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        initialize(db_path)
        try:
            yield
        finally:
            if upstream:
                upstream.client.close()
            if registration_db is not None:
                registration_db.dispose()

    app = FastAPI(title="Top Chef Delivery API", version="0.1.0", lifespan=lifespan)
    app.include_router(registration_router(registration_db, upstream, os.getenv("DELIVERY_REGISTRATION_SECRET", "")))

    @app.middleware("http")
    async def prevent_indexing(request, call_next):
        response = await call_next(request)
        response.headers.update(ROBOTS_HEADER)
        return response

    @app.exception_handler(Exception)
    async def server_error(_request, _error):
        return PlainTextResponse("Internal Server Error", status_code=500, headers=ROBOTS_HEADER)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_, error):
        details = [{key: item[key] for key in ("loc", "msg", "type")} for item in error.errors()]
        return JSONResponse(status_code=422, content={"detail": details})

    def session(credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]):
        if credentials is None or len(credentials.credentials) > (4096 if upstream else 128):
            raise unauthorized()
        if upstream:
            return credentials.credentials, ""
        digest = token_hash(credentials.credentials)
        with connection(db_path) as db:
            row = db.execute(
                "SELECT captain_id FROM sessions WHERE token_hash = ? AND expires_at > ?",
                (digest, int(time.time())),
            ).fetchone()
        if row is None:
            raise unauthorized()
        return row["captain_id"], digest

    def captain_id(auth: Annotated[tuple[int | str, str], Depends(session)]) -> int | str:
        return auth[0]

    @app.get("/health")
    def health():
        with connection(db_path) as db:
            db.execute("SELECT id FROM captains LIMIT 1").fetchone()
        return {"status": "ok"}

    @app.post("/api/v1/auth/login")
    def login(data: Login, response: Response):
        response.headers["Cache-Control"] = "no-store"
        if upstream:
            return upstream.login(data.username.strip(), data.password)
        with connection(db_path) as db:
            captain = db.execute(
                f"SELECT {PROFILE_FIELDS}, password_salt, password_hash FROM captains WHERE username = ?",
                (data.username.strip(),),
            ).fetchone()
        # Run the same password derivation for unknown accounts.
        salt = captain["password_salt"] if captain else "00" * 16
        expected = captain["password_hash"] if captain else "00" * 64
        if not password_matches(data.password, salt, expected) or captain is None:
            raise unauthorized()
        token = secrets.token_urlsafe(32)
        now = int(time.time())
        with connection(db_path, write=True) as db:
            db.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
            db.execute(
                "INSERT INTO sessions (token_hash, captain_id, expires_at) VALUES (?, ?, ?)",
                (token_hash(token), captain["id"], now + SESSION_SECONDS),
            )
            db.execute("UPDATE captains SET availability = 'online' WHERE id = ?", (captain["id"],))
        return {"access_token": token, "token_type": "bearer", "expires_in": SESSION_SECONDS}

    @app.post("/api/v1/auth/logout", status_code=204)
    def logout(auth: Annotated[tuple[int | str, str], Depends(session)]):
        if upstream:
            upstream.request("PATCH", "delivery/me/availability", auth[0], json={"availability": "offline"})
            upstream.request("POST", "auth/logout", auth[0], params={"close_shift": "false"})
            return
        with connection(db_path, write=True) as db:
            db.execute("UPDATE captains SET availability = 'offline' WHERE id = ?", (auth[0],))
            db.execute("DELETE FROM sessions WHERE token_hash = ?", (auth[1],))

    @app.get("/api/v1/me")
    def me(response: Response, current: Annotated[int | str, Depends(captain_id)]):
        response.headers["Cache-Control"] = "no-store"
        if upstream:
            profile = upstream.profile(current)
        else:
            with connection(db_path) as db:
                profile = dict(db.execute(f"SELECT {PROFILE_FIELDS} FROM captains WHERE id = ?", (current,)).fetchone())
        if registration_db is not None:
            profile["captain_profile"] = get_profile(registration_db, profile["id"])
        return profile

    @app.put("/api/v1/me/profile")
    def edit_profile(data: CaptainProfile, response: Response, current: Annotated[int | str, Depends(captain_id)]):
        if registration_db is None:
            raise HTTPException(503, "قاعدة بيانات الدليفري غير متاحة")
        profile_id = upstream.profile(current)["id"] if upstream else current
        response.headers["Cache-Control"] = "no-store"
        return save_profile(registration_db, profile_id, data)

    @app.patch("/api/v1/me/availability")
    def availability(data: StatusChange, current: Annotated[int | str, Depends(captain_id)]):
        if upstream:
            return upstream.request("PATCH", "delivery/me/availability", current, json=data.model_dump())
        with connection(db_path, write=True) as db:
            db.execute("UPDATE captains SET availability = ? WHERE id = ?", (data.availability, current))
        return {"availability": data.availability}

    @app.get("/api/v1/orders")
    def orders(
        current: Annotated[int | str, Depends(captain_id)],
        view: Literal["active", "history"] = "active",
        payment: Literal["all", "cash", "digital"] = "all",
        outcome: Literal["all", "failed"] = "all",
        offset: Annotated[int, Query(ge=0)] = 0,
        limit: Annotated[int, Query(ge=1, le=100)] = 25,
    ):
        is_active = view == "active"
        if outcome == "failed" and (is_active or payment != "all"):
            raise HTTPException(422, "Failed history requires view=history and payment=all")
        if upstream:
            return upstream.request("GET", "delivery/orders", current, params={
                "view": view, "payment": payment, "offset": offset, "limit": limit,
                **({"outcome": outcome} if outcome == "failed" else {}),
            })
        completion_filter = (
            "delivered_at IS NULL AND failed_at IS NULL"
            if is_active else "(delivered_at IS NOT NULL OR failed_at IS NOT NULL)"
        )
        filters = ["captain_id = ?", completion_filter]
        if outcome == "failed":
            filters.append("failed_at IS NOT NULL")
        elif not is_active and payment != "all":
            filters.append("delivered_at IS NOT NULL")
        if payment == "cash":
            filters.append("payment_method = 'cash'")
        elif payment == "digital":
            filters.append("payment_method IN ('instapay', 'wallet')")
        sort = "assigned_at, order_id" if is_active else "COALESCE(delivered_at, failed_at) DESC, order_id DESC"
        fields = f"{ORDER_LIST_FIELDS}, " + ("customer_phone" if is_active else "failed_at, failure_reason")
        with connection(db_path) as db:
            rows = db.execute(
                f"SELECT {fields} FROM assignments LEFT JOIN failed_deliveries USING (order_id) "
                f"WHERE {' AND '.join(filters)} "
                f"ORDER BY {sort} LIMIT ? OFFSET ?", (current, limit + 1, offset),
            ).fetchall()
        return {
            "orders": [order_response(row) for row in rows[:limit]],
            "next_offset": offset + limit if len(rows) > limit else None,
        }

    @app.get("/api/v1/orders/{order_id}")
    def order(order_id: str, current: Annotated[int | str, Depends(captain_id)]):
        if upstream:
            order_id = str(restaurant_order_id(order_id))
            result = upstream.request("GET", f"delivery/orders/{order_id}", current)
            owner = result.get("captain_id")
        else:
            with connection(db_path) as db:
                result = order_response(assigned_order(db, current, order_id))
            owner = current
        if registration_db is not None and type(owner) is int and result["status"] == "out_for_delivery":
            result["destination"] = get_destination(registration_db, owner, order_id, result.get("attempt", 1))
        return result

    @app.put("/api/v1/orders/{order_id}/destination")
    def edit_destination(order_id: str, data: Destination, current: Annotated[int | str, Depends(captain_id)]):
        if registration_db is None:
            raise HTTPException(503, "قاعدة بيانات الدليفري غير متاحة")
        if upstream:
            order_id = str(restaurant_order_id(order_id))
            result = upstream.request("GET", f"delivery/orders/{order_id}", current)
            owner = result.get("captain_id")
            if type(owner) is not int:
                raise HTTPException(502, "تعذّر تحديد صاحب رحلة التوصيل")
        else:
            with connection(db_path) as db:
                result = order_response(assigned_order(db, current, order_id))
            owner = current
        if result["status"] != "out_for_delivery" or result.get("attempt", 1) != data.attempt:
            raise HTTPException(409, "الطلب مش في مرحلة التوصيل أو المحاولة اتغيّرت")
        return save_destination(registration_db, owner, order_id, data)

    @app.post("/api/v1/orders/{order_id}/pickup")
    def pickup(order_id: str, current: Annotated[int | str, Depends(captain_id)], data: AttemptAction | None = None):
        if upstream:
            return upstream.request(
                "POST", f"delivery/orders/{restaurant_order_id(order_id)}/pickup", current,
                **({"json": data.model_dump(exclude_none=True)} if data else {}),
            )
        with connection(db_path, write=True) as db:
            row = assigned_order(db, current, order_id)
            if row["failed_at"]:
                raise HTTPException(409, "Delivery attempt already marked as failed")
            if row["picked_up_at"]:
                return order_response(row)
            if row["ready_at"] is None:
                raise HTTPException(409, "Order is not ready for pickup")
            db.execute("UPDATE assignments SET picked_up_at = ? WHERE order_id = ?", (utc_now(), order_id))
            return order_response(assigned_order(db, current, order_id))

    @app.post("/api/v1/orders/{order_id}/deliver")
    def deliver(order_id: str, data: DeliveryConfirmation, current: Annotated[int | str, Depends(captain_id)]):
        if upstream:
            return upstream.request(
                "POST", f"delivery/orders/{restaurant_order_id(order_id)}/deliver", current,
                json=data.model_dump(exclude_none=True),
            )
        with connection(db_path, write=True) as db:
            row = assigned_order(db, current, order_id)
            if row["failed_at"]:
                raise HTTPException(409, "Delivery attempt already marked as failed")
            if row["delivered_at"]:
                if data.cash_collected != (row["cash_collected_piastres"] is not None):
                    raise HTTPException(409, "Delivery already confirmed with a different payment confirmation")
                return order_response(row)
            if row["picked_up_at"] is None:
                raise HTTPException(409, "Confirm pickup before delivery")
            is_cash = row["payment_method"] == "cash"
            if data.cash_collected != is_cash:
                raise HTTPException(422, "Cash confirmation must match the order payment method")
            collected = row["amount_due_piastres"] if is_cash else None
            db.execute(
                "UPDATE assignments SET delivered_at = ?, cash_collected_piastres = ? WHERE order_id = ?",
                (utc_now(), collected, order_id),
            )
            return order_response(assigned_order(db, current, order_id))

    @app.post("/api/v1/orders/{order_id}/fail")
    def fail(order_id: str, data: FailedDelivery, current: Annotated[int | str, Depends(captain_id)]):
        if upstream:
            return upstream.request(
                "POST", f"delivery/orders/{restaurant_order_id(order_id)}/fail", current,
                json=data.model_dump(exclude_none=True),
            )
        with connection(db_path, write=True) as db:
            row = assigned_order(db, current, order_id)
            if row["failed_at"]:
                if row["failure_reason"] != data.reason:
                    raise HTTPException(409, "Delivery attempt already recorded with a different reason")
                return order_response(row)
            if row["delivered_at"]:
                raise HTTPException(409, "Order already delivered")
            if row["picked_up_at"] is None:
                raise HTTPException(409, "Confirm pickup before reporting a failed delivery")
            db.execute(
                "INSERT INTO failed_deliveries (order_id, failed_at, failure_reason) VALUES (?, ?, ?)",
                (order_id, utc_now(), data.reason),
            )
            return order_response(assigned_order(db, current, order_id))

    @app.get("/api/v1/finances/summary")
    def finances(current: Annotated[int | str, Depends(captain_id)]):
        if upstream:
            return upstream.request("GET", "delivery/finances/summary", current)
        with connection(db_path) as db:
            totals = db.execute("""
                SELECT COUNT(*) AS delivered_count,
                    COALESCE(SUM(cash_collected_piastres), 0) AS collected_cash_piastres,
                    COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN restaurant_due_piastres ELSE 0 END), 0)
                        AS restaurant_cash_share_piastres,
                    COALESCE(SUM(delivery_fee_piastres), 0) AS delivery_fees_piastres,
                    COALESCE(SUM(CASE WHEN payment_method != 'cash' THEN amount_due_piastres ELSE 0 END), 0)
                        AS digital_order_total_piastres
                FROM assignments WHERE captain_id = ? AND delivered_at IS NOT NULL
            """, (current,)).fetchone()
        return dict(totals)

    @app.post("/api/v1/remittances", status_code=201)
    def submit_remittance(data: RemittanceCreate, current: Annotated[int | str, Depends(captain_id)]):
        if not upstream:
            raise HTTPException(501, "Restaurant remittances are unavailable")
        return upstream.request("POST", "delivery/remittances", current, json=data.model_dump(mode="json"))

    @app.patch("/api/v1/remittances/{request_id}")
    def edit_remittance(request_id: int, data: RemittanceEdit, current: Annotated[int | str, Depends(captain_id)]):
        if not upstream:
            raise HTTPException(501, "Restaurant remittances are unavailable")
        return upstream.request("PATCH", f"delivery/remittances/{request_id}", current, json=data.model_dump())

    candidate_web_dirs = [
        Path(__file__).resolve().parent.parent / "dist",
        Path.cwd() / "dist",
    ]
    default_web_dir = next((p for p in candidate_web_dirs if p.is_dir()), None)
    web_dir = os.getenv("DELIVERY_WEB_DIR") or (str(default_web_dir) if default_web_dir else None)
    if web_dir:
        app.mount("/", StaticFiles(directory=web_dir, html=True), name="delivery-web")
    configure_logfire(app)
    return app


app = create_app()
