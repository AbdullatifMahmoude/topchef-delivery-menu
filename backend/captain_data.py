import base64
import binascii
from io import BytesIO
from typing import Annotated

from fastapi import HTTPException
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import Column, Float, Integer, LargeBinary, String, Table, select
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.engine import Connection, Engine

from .registration import metadata

profiles = Table(
    "captain_profiles", metadata,
    Column("captain_id", Integer, primary_key=True),
    Column("display_name", String(100), nullable=False),
    Column("vehicle", String(100), nullable=False),
    Column("photo", LargeBinary),
)
destinations = Table(
    "captain_destinations", metadata,
    Column("captain_id", Integer, primary_key=True),
    Column("order_id", String(64), primary_key=True),
    Column("attempt", Integer, primary_key=True),
    Column("latitude", Float, nullable=False),
    Column("longitude", Float, nullable=False),
)


class CaptainProfile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)] = ""
    vehicle: Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)] = ""
    photo: str | None = Field(default=None, max_length=524288)


class Destination(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    attempt: int = Field(strict=True, ge=1)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)


def normalize_photo(value: str) -> bytes:
    try:
        raw = base64.b64decode(value, validate=True)
        with Image.open(BytesIO(raw), formats=["JPEG", "PNG", "WEBP"]) as image:
            if image.width * image.height > 8_000_000:
                raise ValueError("Photo is too large")
            image = ImageOps.exif_transpose(image).convert("RGB")
            image.thumbnail((320, 320))
            output = BytesIO()
            image.save(output, "JPEG", quality=82)
            return output.getvalue()
    except (binascii.Error, UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError) as exc:
        raise HTTPException(422, "الصورة لازم تكون JPEG أو PNG أو WebP بحجم مناسب") from exc


def upsert(conn: Connection, table: Table, identity: dict, fields: dict) -> None:
    insert = postgres_insert if conn.dialect.name == "postgresql" else sqlite_insert
    statement = insert(table).values(**identity, **fields)
    conn.execute(statement.on_conflict_do_update(index_elements=list(identity), set_=fields))


def profile_payload(row) -> dict:
    if row is None:
        return {"display_name": "", "vehicle": "", "photo": None}
    photo = base64.b64encode(row.photo).decode("ascii") if row.photo else None
    return {"display_name": row.display_name, "vehicle": row.vehicle, "photo": photo}


def get_profile(db: Engine, captain_id: int) -> dict:
    with db.connect() as conn:
        return profile_payload(conn.execute(select(profiles).where(profiles.c.captain_id == captain_id)).one_or_none())


def save_profile(db: Engine, captain_id: int, data: CaptainProfile) -> dict:
    fields = {"display_name": data.display_name, "vehicle": data.vehicle}
    if "photo" in data.model_fields_set:
        fields["photo"] = normalize_photo(data.photo) if data.photo is not None else None
    with db.begin() as conn:
        upsert(conn, profiles, {"captain_id": captain_id}, fields)
        return profile_payload(conn.execute(select(profiles).where(profiles.c.captain_id == captain_id)).one())


def get_destination(db: Engine, captain_id: int, order_id: str, attempt: int) -> dict | None:
    query = select(destinations.c.latitude, destinations.c.longitude).where(
        destinations.c.captain_id == captain_id, destinations.c.order_id == order_id, destinations.c.attempt == attempt,
    )
    with db.connect() as conn:
        row = conn.execute(query).mappings().one_or_none()
        return dict(row) if row else None


def save_destination(db: Engine, captain_id: int, order_id: str, data: Destination) -> dict:
    fields = {"latitude": data.latitude, "longitude": data.longitude}
    with db.begin() as conn:
        upsert(conn, destinations, {"captain_id": captain_id, "order_id": order_id, "attempt": data.attempt}, fields)
    return fields
