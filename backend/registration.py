import hashlib
import hmac
import os
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

import bcrypt
from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, ConfigDict, EmailStr, Field, StringConstraints
from sqlalchemy import (
    Column, DateTime, Index, Integer, MetaData, String, Table, create_engine, delete, func, insert, select, update,
)
from sqlalchemy.engine import Engine, make_url

from .restaurant import Restaurant

SERVICE_HEADER = "X-Delivery-Registration-Key"
CODE_LIFETIME = 600
MAIL_RATE_LIMIT_LOCK = 41701001
RegistrationId = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]
metadata = MetaData()
registrations = Table(
    "delivery_registrations", metadata,
    Column("id", String(64), primary_key=True),
    Column("email", String(200), nullable=False),
    Column("full_name", String(200), nullable=False),
    Column("phone", String(15), nullable=False),
    Column("password_hash", String(60)),
    Column("code_hash", String(64)),
    Column("attempts", Integer, nullable=False, default=0),
    Column("status", String(20), nullable=False),
    Column("created_at", DateTime, nullable=False),
    Column("expires_at", DateTime, nullable=False),
    Column("verified_at", DateTime),
    Column("decided_at", DateTime),
    Column("decided_by", Integer),
    Column("user_id", Integer),
    Index("ix_delivery_registration_review", "status", "verified_at", "id"),
    Index("ix_delivery_registration_mail", "email", "created_at"),
    Index("ix_delivery_registration_created", "created_at"),
)


class RegistrationStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: Annotated[EmailStr, Field(max_length=200)]
    full_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=200)]
    phone: Annotated[str, StringConstraints(pattern=r"^01[0125][0-9]{8}$")]
    password: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9]{6,72}$")]


class RegistrationToken(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_token: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{43}$")]


class RegistrationVerify(RegistrationToken):
    code: Annotated[str, StringConstraints(pattern=r"^[0-9]{6}$")]


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    outcome: Literal["approved", "rejected"]
    admin_id: int = Field(strict=True, gt=0)


def registration_engine() -> Engine | None:
    value = os.getenv("DELIVERY_DATABASE_URL")
    if not value:
        return None
    url = make_url(value)
    if url.drivername not in {"postgres", "postgresql", "postgresql+psycopg"}:
        raise ValueError("DELIVERY_DATABASE_URL must point to the delivery PostgreSQL database")
    return create_engine(url.set(drivername="postgresql+psycopg"), pool_pre_ping=True, pool_size=2, max_overflow=2,
                         hide_parameters=True)


def now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def public_status(status: str) -> str:
    return "pending" if status == "approving" else status


def registration_router(engine: Engine | None, restaurant: Restaurant | None, key: str) -> APIRouter:
    router = APIRouter(tags=["Delivery registration"])
    table = registrations

    def database() -> Engine:
        if engine is None or not restaurant or len(key) < 32:
            raise HTTPException(503, "Delivery registration is unavailable")
        return engine

    def authorize_main(x_delivery_registration_key: Annotated[str, Header(alias=SERVICE_HEADER)] = "") -> None:
        database()
        if not hmac.compare_digest(x_delivery_registration_key.encode(), key.encode()):
            raise HTTPException(403, "Restaurant service authentication failed")

    def code_hash(registration_id: str, code: str) -> str:
        return hmac.new(key.encode(), f"delivery-otp:{registration_id}:{code}".encode(), "sha256").hexdigest()

    @router.post("/api/v1/registration/start", status_code=201)
    def start(data: RegistrationStart, db: Annotated[Engine, Depends(database)]):
        email = data.email.lower()
        token = secrets.token_urlsafe(32)
        registration_id = digest(token)
        code = f"{secrets.randbelow(1_000_000):06d}"
        with db.begin() as conn:
            if conn.dialect.name == "postgresql":
                conn.execute(select(func.pg_advisory_xact_lock(MAIL_RATE_LIMIT_LOCK)))
            started = now()
            hour_ago = started - timedelta(hours=1)
            conn.execute(delete(table).where(table.c.status.in_(("unverified", "send_failed")), table.c.created_at < hour_ago))
            recent_email = select(table.c.id).where(table.c.email == email, table.c.created_at >= started - timedelta(minutes=1))
            if conn.scalar(recent_email.limit(1)):
                raise HTTPException(429, "انتظر دقيقة قبل طلب كود جديد")
            if conn.scalar(select(func.count()).select_from(table).where(table.c.created_at >= hour_ago)) >= 60:
                raise HTTPException(429, "تم الوصول للحد المؤقت لرسائل التسجيل")
            conn.execute(insert(table).values(
                id=registration_id, email=email, full_name=data.full_name, phone=data.phone,
                password_hash=bcrypt.hashpw(data.password.encode(), bcrypt.gensalt(rounds=12)).decode(),
                code_hash=code_hash(registration_id, code), status="unverified", created_at=started,
                expires_at=started + timedelta(seconds=CODE_LIFETIME),
            ))
        try:
            restaurant.request("POST", "internal/delivery-registration/email", headers={SERVICE_HEADER: key},
                               json={"email": email, "code": code}, timeout=30)
        except HTTPException:
            with db.begin() as conn:
                conn.execute(update(table).where(table.c.id == registration_id).values(
                    status="send_failed", code_hash=None, password_hash=None,
                ))
            raise
        return {"request_token": token, "expires_in": CODE_LIFETIME}

    @router.post("/api/v1/registration/verify")
    def verify(data: RegistrationVerify, db: Annotated[Engine, Depends(database)]):
        registration_id = digest(data.request_token)
        with db.begin() as conn:
            row = conn.execute(select(table).where(table.c.id == registration_id).with_for_update()).mappings().one_or_none()
            if row is None or row["status"] == "send_failed" or (row["status"] == "unverified" and row["expires_at"] <= now()):
                raise HTTPException(410, "انتهت صلاحية الكود")
            if row["status"] != "unverified":
                return {"status": public_status(row["status"])}
            if row["attempts"] >= 5:
                raise HTTPException(429, "اطلب كود جديد")
            matches = hmac.compare_digest(row["code_hash"], code_hash(registration_id, data.code))
            changes = {"status": "pending", "verified_at": now(), "code_hash": None} if matches else {"attempts": row["attempts"] + 1}
            conn.execute(update(table).where(table.c.id == registration_id).values(**changes))
        if not matches:
            raise HTTPException(422, "الكود غير صحيح")
        return {"status": "pending"}

    @router.post("/api/v1/registration/status")
    def status(data: RegistrationToken, db: Annotated[Engine, Depends(database)]):
        with db.connect() as conn:
            row = conn.execute(select(table.c.status, table.c.expires_at).where(
                table.c.id == digest(data.request_token),
            )).one_or_none()
            if row is None or row.status == "send_failed" or (row.status == "unverified" and row.expires_at <= now()):
                raise HTTPException(410, "انتهت صلاحية الطلب")
            return {"status": public_status(row.status)}

    @router.get("/internal/registrations", dependencies=[Depends(authorize_main)], include_in_schema=False)
    def pending(
        db: Annotated[Engine, Depends(database)], offset: Annotated[int, Query(ge=0)] = 0,
        limit: Annotated[int, Query(ge=1, le=100)] = 25,
    ):
        with db.connect() as conn:
            rows = conn.execute(select(table.c.id, table.c.email, table.c.full_name, table.c.phone).where(
                table.c.status.in_(("pending", "approving")),
            ).order_by(table.c.verified_at, table.c.id).limit(limit + 1).offset(offset)).mappings().all()
            return {"requests": [dict(row) for row in rows[:limit]],
                    "next_offset": offset + limit if len(rows) > limit else None}

    @router.post("/internal/registrations/{registration_id}/decision", dependencies=[Depends(authorize_main)],
                 include_in_schema=False)
    def decide(registration_id: RegistrationId, data: Decision, db: Annotated[Engine, Depends(database)]):
        matching = table.c.id == registration_id
        with db.begin() as conn:
            row = conn.execute(select(table).where(matching).with_for_update()).mappings().one_or_none()
            if row is None or row["status"] in {"unverified", "send_failed"}:
                raise HTTPException(404, "طلب التسجيل غير موجود")
            if row["status"] == data.outcome:
                return {"status": data.outcome}
            if row["status"] not in {"pending", "approving"}:
                raise HTTPException(409, "تم البت في الطلب بالفعل")
            if data.outcome == "rejected":
                if row["status"] == "approving":
                    raise HTTPException(409, "استكمل الموافقة قبل تغيير القرار")
                conn.execute(update(table).where(matching).values(
                    status="rejected", decided_at=now(), decided_by=data.admin_id, password_hash=None,
                ))
                return {"status": "rejected"}
            if row["status"] == "pending":
                conn.execute(update(table).where(matching).values(status="approving", decided_by=data.admin_id))

        conflict = None
        with db.begin() as conn:
            row = conn.execute(select(table).where(matching).with_for_update()).mappings().one()
            if row["status"] == "approved":
                return {"status": "approved"}
            if row["status"] != "approving":
                raise HTTPException(409, "حالة الطلب اتغيّرت. راجع الطلب قبل المحاولة مرة تانية")
            try:
                account = restaurant.request("POST", "internal/delivery-registration/account", headers={SERVICE_HEADER: key}, json={
                    "registration_id": registration_id,
                    **{name: row[name] for name in ("email", "full_name", "phone", "password_hash")},
                })
            except HTTPException as exc:
                if exc.status_code != 409:
                    raise
                conflict = exc
                conn.execute(update(table).where(matching).values(status="pending", decided_by=None))
            else:
                if not account or type(account.get("user_id")) is not int or account["user_id"] < 1:
                    raise HTTPException(502, "تعذّر تأكيد إنشاء الحساب")
                conn.execute(update(table).where(matching).values(
                    status="approved", decided_at=now(), user_id=account["user_id"], password_hash=None,
                ))
        if conflict:
            raise conflict
        return {"status": "approved"}

    return router
