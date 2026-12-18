import hashlib
import hmac
import os
import secrets
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

import bcrypt
from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, ConfigDict, EmailStr, Field, StringConstraints
from sqlalchemy import (
    Column, DateTime, Index, Integer, MetaData, String, Table, case, create_engine, delete, func, insert,
    or_, select, update,
)
from sqlalchemy.engine import Connection, Engine, make_url

from .restaurant import Restaurant

SERVICE_HEADER = "X-Delivery-Registration-Key"
CODE_LIFETIME = 600
MAIL_RATE_LIMIT_LOCK = 41701001
PHONE_LOCK_NAMESPACE = 41701002
VERIFY_OLD_EMAIL = "verify_old_email"
VERIFY_NEW_EMAIL = "verify_new_email"
AWAITING_CODE = ("unverified", VERIFY_OLD_EMAIL, VERIFY_NEW_EMAIL)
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
    value = os.getenv("DELIVERY_DATABASE_URL", "").strip() or os.getenv("DATABASE_URL", "").strip()
    if not value:
        return None
    url = make_url(value)
    if url.drivername not in {"postgres", "postgresql", "postgresql+psycopg"}:
        raise ValueError("DATABASE_URL or DELIVERY_DATABASE_URL must point to the delivery PostgreSQL database")
    return create_engine(url.set(drivername="postgresql+psycopg"), pool_pre_ping=True, pool_size=2, max_overflow=2,
                         hide_parameters=True)


def now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def public_status(status: str) -> str:
    return "pending" if status == "approving" else status


@contextmanager
def registration_write(db: Engine):
    with db.begin() as conn:
        if conn.dialect.name == "sqlite":
            conn.exec_driver_sql("BEGIN IMMEDIATE")
        yield conn


def lock_phone(conn: Connection, phone: str) -> None:
    if conn.dialect.name == "postgresql":
        conn.execute(select(func.pg_advisory_xact_lock(PHONE_LOCK_NAMESPACE, int(phone))))


def registration_router(engine: Engine | None, restaurant: Restaurant | None, key: str) -> APIRouter:
    router = APIRouter(tags=["Delivery registration"])
    table = registrations
    visible_statuses = ("pending", "approving", "approved")
    review_order = (
        case((table.c.status == "approved", 0), (table.c.status == "approving", 1), else_=2),
        table.c.created_at.desc(),
        table.c.id.desc(),
    )

    def database() -> Engine:
        if engine is None or not restaurant or len(key) < 32:
            raise HTTPException(503, "Delivery registration is unavailable")
        return engine

    def authorize_main(x_delivery_registration_key: Annotated[str, Header(alias=SERVICE_HEADER)] = "") -> None:
        database()
        if not hmac.compare_digest(x_delivery_registration_key.encode(), key.encode()):
            raise HTTPException(403, "Restaurant service authentication failed")

    def code_hash(registration_id: str, code: str, stage: str = "unverified", prior_email: str = "") -> str:
        # Keep codes issued before deployment valid in the original single-email flow.
        message = f"delivery-otp:{registration_id}:{code}"
        if stage != "unverified":
            message = f"{message}:{stage}:{prior_email}"
        return hmac.new(key.encode(), message.encode(), "sha256").hexdigest()

    def active_request(conn: Connection, phone: str):
        return conn.execute(
            select(table.c.id, table.c.email, table.c.status, table.c.created_at)
            .where(table.c.phone == phone, table.c.status.in_(visible_statuses))
            .order_by(*review_order)
            .limit(1)
        ).one_or_none()

    def lock_request(conn: Connection, registration_id: str):
        # The phone on an existing submission is immutable.
        phone = conn.scalar(select(table.c.phone).where(table.c.id == registration_id))
        if phone is None:
            return None
        lock_phone(conn, phone)
        return conn.execute(select(table).where(table.c.id == registration_id)).mappings().one_or_none()

    def deliver_code(db: Engine, registration_id: str, email: str, code: str, hashed_code: str) -> None:
        try:
            restaurant.request("POST", "internal/delivery-registration/email", headers={SERVICE_HEADER: key},
                               json={"email": email, "code": code}, timeout=30)
        except HTTPException:
            with registration_write(db) as conn:
                conn.execute(update(table).where(table.c.id == registration_id, table.c.code_hash == hashed_code).values(
                    status="send_failed", code_hash=None, password_hash=None,
                ))
            raise

    @router.post("/api/v1/registration/start", status_code=201)
    def start(data: RegistrationStart, db: Annotated[Engine, Depends(database)]):
        email = data.email.lower()
        token = secrets.token_urlsafe(32)
        registration_id = digest(token)
        code = f"{secrets.randbelow(1_000_000):06d}"
        with registration_write(db) as conn:
            if conn.dialect.name == "postgresql":
                conn.execute(select(func.pg_advisory_xact_lock(MAIL_RATE_LIMIT_LOCK)))
            lock_phone(conn, data.phone)
            started = now()
            hour_ago = started - timedelta(hours=1)
            duplicates = conn.scalars(select(table.c.password_hash).where(
                table.c.phone == data.phone, table.c.email == email, table.c.full_name == data.full_name,
                table.c.password_hash.is_not(None),
                or_(
                    table.c.status.in_(("pending", "approving")),
                    table.c.status.in_(AWAITING_CODE) & (table.c.expires_at > started),
                ),
            )).all()
            if any(bcrypt.checkpw(data.password.encode(), saved.encode()) for saved in duplicates):
                raise HTTPException(409, "بعت طلب تسجيل بالبيانات دي قبل كده")

            conn.execute(delete(table).where(table.c.status.in_((*AWAITING_CODE, "send_failed")),
                                             table.c.expires_at < hour_ago))
            recent_email = select(table.c.id).where(table.c.email == email, table.c.created_at >= started - timedelta(minutes=1))
            if conn.scalar(recent_email.limit(1)):
                raise HTTPException(429, "انتظر دقيقة قبل طلب كود جديد")
            if conn.scalar(select(func.count()).select_from(table).where(table.c.created_at >= hour_ago)) >= 60:
                raise HTTPException(429, "تم الوصول للحد المؤقت لرسائل التسجيل")
            active = active_request(conn, data.phone)
            if active and active.status == "approving":
                raise HTTPException(409, "طلب التسجيل لنفس الرقم تحت الموافقة حاليًا")
            prior_email = active.email if active and active.status == "pending" and active.email != email else ""
            stage = VERIFY_OLD_EMAIL if prior_email else "unverified"
            hashed_code = code_hash(registration_id, code, stage, prior_email)
            conn.execute(insert(table).values(
                id=registration_id, email=email, full_name=data.full_name, phone=data.phone,
                password_hash=bcrypt.hashpw(data.password.encode(), bcrypt.gensalt(rounds=12)).decode(),
                code_hash=hashed_code, status=stage, created_at=started,
                expires_at=started + timedelta(seconds=CODE_LIFETIME),
            ))
        deliver_code(db, registration_id, prior_email or email, code, hashed_code)
        result = {"request_token": token, "expires_in": CODE_LIFETIME}
        if prior_email:
            result["status"] = stage
        return result

    @router.post("/api/v1/registration/verify")
    def verify(data: RegistrationVerify, db: Annotated[Engine, Depends(database)]):
        registration_id = digest(data.request_token)
        next_code = None
        with registration_write(db) as conn:
            row = lock_request(conn, registration_id)
            if row is None or row["status"] == "send_failed" or (row["status"] in AWAITING_CODE and row["expires_at"] <= now()):
                raise HTTPException(410, "انتهت صلاحية الكود")
            stage = row["status"]
            if stage not in AWAITING_CODE:
                return {"status": public_status(stage)}
            if row["attempts"] >= 5:
                raise HTTPException(429, "اطلب كود جديد")
            active = active_request(conn, row["phone"])
            prior_email = ""
            if stage != "unverified":
                if active is None or active.email == row["email"]:
                    raise HTTPException(409, "الطلب السابق اتغيّر. ابدأ طلب تحديث جديد")
                prior_email = active.email
            matches = hmac.compare_digest(row["code_hash"], code_hash(registration_id, data.code, stage, prior_email))
            matching = table.c.id == registration_id
            if not matches:
                conn.execute(update(table).where(matching).values(attempts=row["attempts"] + 1))
            elif active and active.status == "approving":
                raise HTTPException(409, "طلب التسجيل لنفس الرقم تحت الموافقة حاليًا")
            elif active and (
                active.status == "approved"
                or (active.created_at, active.id) > (row["created_at"], registration_id)
                or (stage == "unverified" and active.email != row["email"])
            ):
                result = "superseded"
                conn.execute(update(table).where(matching).values(status=result, code_hash=None, password_hash=None))
            elif stage == VERIFY_OLD_EMAIL:
                result = VERIFY_NEW_EMAIL
                # Even a coincidentally repeated code would let the former code confirm the new address.
                code = f"{(int(data.code) + 1 + secrets.randbelow(999_999)) % 1_000_000:06d}"
                hashed_code = code_hash(registration_id, code, result, prior_email)
                conn.execute(update(table).where(matching).values(
                    status=result, code_hash=hashed_code, expires_at=now() + timedelta(seconds=CODE_LIFETIME), attempts=0,
                ))
                next_code = (row["email"], code, hashed_code)
            else:
                result = "pending"
                conn.execute(update(table).where(table.c.phone == row["phone"], table.c.status == "pending").values(
                    status="superseded", code_hash=None, password_hash=None,
                ))
                conn.execute(update(table).where(matching).values(status=result, verified_at=now(), code_hash=None))
        if not matches:
            raise HTTPException(422, "الكود غير صحيح")
        if next_code:
            deliver_code(db, registration_id, *next_code)
        return {"status": result}

    @router.post("/api/v1/registration/status")
    def status(data: RegistrationToken, db: Annotated[Engine, Depends(database)]):
        with db.connect() as conn:
            row = conn.execute(select(table.c.status, table.c.expires_at).where(
                table.c.id == digest(data.request_token),
            )).one_or_none()
            if row is None or row.status == "send_failed" or (row.status in AWAITING_CODE and row.expires_at <= now()):
                raise HTTPException(410, "انتهت صلاحية الطلب")
            return {"status": public_status(row.status)}

    @router.get("/internal/registrations", dependencies=[Depends(authorize_main)], include_in_schema=False)
    def pending(
        db: Annotated[Engine, Depends(database)], offset: Annotated[int, Query(ge=0)] = 0,
        limit: Annotated[int, Query(ge=1, le=100)] = 25,
    ):
        ranked = select(
            table.c.id, table.c.email, table.c.full_name, table.c.phone, table.c.verified_at, table.c.status,
            func.row_number().over(
                partition_by=table.c.phone,
                order_by=review_order,
            ).label("rank"),
        ).where(table.c.status.in_(visible_statuses)).subquery()
        with db.connect() as conn:
            rows = conn.execute(select(ranked.c.id, ranked.c.email, ranked.c.full_name, ranked.c.phone).where(
                ranked.c.rank == 1, ranked.c.status.in_(("pending", "approving")),
            ).order_by(ranked.c.verified_at, ranked.c.id).limit(limit + 1).offset(offset)).mappings().all()
            return {"requests": [dict(row) for row in rows[:limit]],
                    "next_offset": offset + limit if len(rows) > limit else None}

    @router.post("/internal/registrations/{registration_id}/decision", dependencies=[Depends(authorize_main)],
                 include_in_schema=False)
    def decide(registration_id: RegistrationId, data: Decision, db: Annotated[Engine, Depends(database)]):
        matching = table.c.id == registration_id
        with registration_write(db) as conn:
            row = lock_request(conn, registration_id)
            if row is None or row["status"] in (*AWAITING_CODE, "send_failed"):
                raise HTTPException(404, "طلب التسجيل غير موجود")
            if row["status"] == data.outcome:
                return {"status": data.outcome}
            if row["status"] not in {"pending", "approving"}:
                raise HTTPException(409, "تم البت في الطلب بالفعل")
            active = active_request(conn, row["phone"])
            if active is None or active.id != registration_id:
                raise HTTPException(409, "طلب التسجيل اتغيّر. حدّث القائمة")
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
        with registration_write(db) as conn:
            row = lock_request(conn, registration_id)
            if row is None:
                raise HTTPException(404, "طلب التسجيل غير موجود")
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
