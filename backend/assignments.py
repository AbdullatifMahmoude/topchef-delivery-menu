import json
from datetime import UTC, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Money = Annotated[int, Field(strict=True, ge=0, le=100_000_000)]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]
Availability = Literal["online", "break", "offline"]

ORDER_FIELDS = """
    order_id, customer_name, customer_phone, customer_address, notes, items_json,
    payment_method, amount_due_piastres, delivery_fee_piastres, restaurant_due_piastres,
    assigned_at, ready_at, picked_up_at, delivered_at, cash_collected_piastres,
    failed_at, failure_reason
"""
ORDER_LIST_FIELDS = """
    order_id, customer_name, customer_address, payment_method, amount_due_piastres,
    delivery_fee_piastres, assigned_at, ready_at, picked_up_at, delivered_at
"""


class OrderItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Text
    quantity: Annotated[int, Field(strict=True, ge=1, le=1000)]


class LocalAssignment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    order_id: Text
    customer_name: Text
    customer_phone: Text
    customer_address: Text
    notes: str = Field(default="", max_length=1000)
    items: list[OrderItem] = Field(default_factory=list, max_length=100)
    payment_method: Literal["cash", "instapay", "wallet"]
    amount_due_piastres: Money
    delivery_fee_piastres: Money
    restaurant_due_piastres: Money
    ready: bool = False


def utc_now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds")


def load_local_assignment(db, captain_id: int, data: LocalAssignment) -> None:
    now = utc_now()
    result = db.execute("""
        INSERT INTO assignments (
            order_id, captain_id, customer_name, customer_phone, customer_address, notes,
            items_json, payment_method, amount_due_piastres, delivery_fee_piastres,
            restaurant_due_piastres, assigned_at, ready_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(order_id) DO UPDATE SET
            captain_id = excluded.captain_id,
            customer_name = excluded.customer_name,
            customer_phone = excluded.customer_phone,
            customer_address = excluded.customer_address,
            notes = excluded.notes,
            items_json = excluded.items_json,
            payment_method = excluded.payment_method,
            amount_due_piastres = excluded.amount_due_piastres,
            delivery_fee_piastres = excluded.delivery_fee_piastres,
            restaurant_due_piastres = excluded.restaurant_due_piastres,
            assigned_at = CASE WHEN assignments.captain_id = excluded.captain_id
                THEN assignments.assigned_at ELSE excluded.assigned_at END,
            ready_at = CASE WHEN excluded.ready_at IS NULL THEN NULL
                ELSE COALESCE(assignments.ready_at, excluded.ready_at) END
        WHERE assignments.picked_up_at IS NULL
    """, (
        data.order_id, captain_id, data.customer_name, data.customer_phone, data.customer_address,
        data.notes, json.dumps([item.model_dump() for item in data.items], ensure_ascii=False),
        data.payment_method, data.amount_due_piastres, data.delivery_fee_piastres,
        data.restaurant_due_piastres, now, now if data.ready else None,
    ))
    if not result.rowcount:
        raise ValueError("Cannot replace an assignment after pickup")


def order_response(row) -> dict:
    order = dict(row)
    if "items_json" in order:
        order["items"] = json.loads(order.pop("items_json"))
    if order.get("failed_at"):
        order["status"] = "failed"
    elif order["delivered_at"]:
        order["status"] = "delivered"
    elif order["picked_up_at"]:
        order["status"] = "out_for_delivery"
    elif order["ready_at"]:
        order["status"] = "ready"
    else:
        order["status"] = "pending"
    return order
