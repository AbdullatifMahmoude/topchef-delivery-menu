from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from backend.assignments import LocalAssignment, load_local_assignment
from backend.main import create_app
from backend.store import connection, create_captain

PASSWORD = "local-test-password"
BASE = "/api/v1"


@pytest.fixture
def api(tmp_path):
    path = tmp_path / "delivery.sqlite3"
    with TestClient(create_app(path)) as client:
        with connection(path, write=True) as db:
            first = create_captain(db, "first", "First", "Demo", "Bike", PASSWORD)
            second = create_captain(db, "second", "Second", "Demo", "Bike", PASSWORD)

        def assign(captain=first, *, order_id="42", ready=False, payment="cash"):
            order = LocalAssignment(
                order_id=order_id, customer_name="Demo", customer_phone="000",
                customer_address="Demo", payment_method=payment, amount_due_piastres=35000,
                delivery_fee_piastres=3000, restaurant_due_piastres=32000, ready=ready,
            )
            with connection(path, write=True) as db:
                load_local_assignment(db, captain, order)

        def login(username):
            response = client.post(f"{BASE}/auth/login", json={"username": username, "password": PASSWORD})
            assert response.status_code == 200
            return {"Authorization": f"Bearer {response.json()['access_token']}"}

        yield client, assign, login, second


def test_assignment_pickup_and_cash_delivery(api):
    client, assign, login, _ = api
    headers = login("first")
    order = f"{BASE}/orders/42"
    assign()
    assert client.get(order, headers=headers).json()["status"] == "pending"
    assigned = client.get(f"{BASE}/orders", headers=headers).json()["orders"]
    assert [(row["order_id"], row["status"]) for row in assigned] == [("42", "pending")]
    assert client.post(f"{order}/pickup", headers=headers).status_code == 409
    assign(ready=True)
    assert client.get(order, headers=headers).json()["status"] == "ready"
    assert client.post(f"{order}/deliver", headers=headers, json={}).status_code == 409

    pickup = client.post(f"{order}/pickup", headers=headers).json()
    assert pickup["status"] == "out_for_delivery"
    assert client.post(f"{order}/pickup", headers=headers).json() == pickup
    assert client.post(f"{order}/deliver", headers=headers, json={}).status_code == 422

    def deliver():
        return client.post(f"{order}/deliver", headers=headers, json={"cash_collected": True})

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = list(pool.map(lambda _: deliver(), range(2)))
    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    assert first.json()["cash_collected_piastres"] == 35000
    assert first.json()["status"] == "delivered"
    assert client.post(f"{order}/deliver", headers=headers, json={}).status_code == 409
    assert client.get(f"{BASE}/orders", headers=headers).json()["orders"] == []
    history = client.get(f"{BASE}/orders?view=history&payment=cash", headers=headers).json()["orders"]
    assert [(entry["order_id"], entry["status"]) for entry in history] == [("42", "delivered")]
    assert "customer_phone" not in history[0]
    assert "items" not in history[0]
    assert client.get(f"{BASE}/finances/summary", headers=headers).json() == {
        "delivered_count": 1, "collected_cash_piastres": 35000, "restaurant_cash_share_piastres": 32000,
        "delivery_fees_piastres": 3000, "digital_order_total_piastres": 0,
    }


def test_reassignment_and_digital_delivery(api):
    client, assign, login, second = api
    first_headers, second_headers = login("first"), login("second")
    assign(ready=True, payment="wallet")
    order = f"{BASE}/orders/42"
    assert client.get(order, headers=second_headers).status_code == 404
    assign(second, ready=True, payment="wallet")
    assert client.get(f"{BASE}/orders", headers=first_headers).json()["orders"] == []
    assert client.post(f"{order}/pickup", headers=first_headers).status_code == 404
    assert client.post(f"{order}/pickup", headers=second_headers).status_code == 200
    with pytest.raises(ValueError, match="after pickup"):
        assign(ready=True)
    assert client.post(f"{order}/deliver", headers=first_headers, json={}).status_code == 404
    assert client.post(
        f"{order}/deliver", headers=second_headers, json={"cash_collected": True},
    ).status_code == 422
    delivered = client.post(f"{order}/deliver", headers=second_headers, json={})
    assert delivered.status_code == 200
    assert delivered.json()["cash_collected_piastres"] is None
    assert client.get(f"{BASE}/orders?view=history&payment=cash", headers=second_headers).json()["orders"] == []
    assert client.get(f"{BASE}/finances/summary", headers=second_headers).json()["digital_order_total_piastres"] == 35000


def test_session_and_availability(api):
    client, _, login, _ = api
    assert client.get(f"{BASE}/me").status_code == 401
    assert client.post(f"{BASE}/auth/login", json={"username": "first", "password": "wrong"}).status_code == 401
    headers = login("first")
    other_session = login("first")
    assert client.get("/health").json() == {"status": "ok"}
    assert client.get(f"{BASE}/me", headers=headers).json()["availability"] == "online"
    assert client.patch(f"{BASE}/me/availability", headers=headers, json={"availability": "break"}).status_code == 200
    profile = client.get(f"{BASE}/me", headers=headers).json()
    assert profile["availability"] == "break"
    assert client.get(f"{BASE}/me", headers=other_session).json()["availability"] == "break"
    assert "password_hash" not in profile
    assert client.post(f"{BASE}/auth/logout", headers=headers).status_code == 204
    assert client.get(f"{BASE}/me", headers=headers).status_code == 401
    assert client.get(f"{BASE}/me", headers=other_session).json()["availability"] == "offline"
    assert client.get(f"{BASE}/me", headers=login("first")).json()["availability"] == "online"


def test_failed_delivery_leaves_active_list_and_does_not_collect_cash(api):
    client, assign, login, _ = api
    captain, other = login("first"), login("second")
    orders = f"{BASE}/orders"
    assign(ready=True)
    fail = f"{orders}/42/fail"
    reason = {"reason": "العميل لا يرد"}
    assert client.post(fail, headers=other, json=reason).status_code == 404
    assert client.post(fail, headers=captain, json=reason).status_code == 409
    assert client.post(f"{orders}/42/pickup", headers=captain).status_code == 200
    assert client.post(fail, headers=captain, json={"reason": "  "}).status_code == 422
    reported = client.post(fail, headers=captain, json=reason)
    assert reported.status_code == 200
    assert reported.json()["status"] == "failed"
    assert reported.json()["failure_reason"] == reason["reason"]
    assert reported.json()["cash_collected_piastres"] is None
    assert client.post(fail, headers=captain, json=reason).json() == reported.json()
    assert client.post(fail, headers=captain, json={"reason": "New reason"}).status_code == 409
    assert client.post(f"{orders}/42/deliver", headers=captain, json={"cash_collected": True}).status_code == 409
    assert client.get(orders, headers=captain).json()["orders"] == []
    assert client.get(f"{orders}?view=history&payment=cash", headers=captain).json()["orders"] == []
    history = client.get(f"{orders}?view=history&outcome=failed", headers=captain).json()["orders"]
    assert [(item["order_id"], item["failure_reason"]) for item in history] == [("42", reason["reason"])]
    assert all(value == 0 for value in client.get(f"{BASE}/finances/summary", headers=captain).json().values())


def test_delivery_and_failure_cannot_both_win(api):
    client, assign, login, _ = api
    headers = login("first")
    order = f"{BASE}/orders/42"
    assign(ready=True)
    assert client.post(f"{order}/pickup", headers=headers).status_code == 200

    with ThreadPoolExecutor(max_workers=2) as pool:
        deliver = pool.submit(client.post, f"{order}/deliver", headers=headers, json={"cash_collected": True})
        fail = pool.submit(client.post, f"{order}/fail", headers=headers, json={"reason": "Client unavailable"})
        assert sorted([deliver.result().status_code, fail.result().status_code]) == [200, 409]

    result = client.get(order, headers=headers).json()
    assert (result["delivered_at"] is None) != (result["failed_at"] is None)
    finances = client.get(f"{BASE}/finances/summary", headers=headers).json()
    assert finances["collected_cash_piastres"] == (35000 if result["status"] == "delivered" else 0)
