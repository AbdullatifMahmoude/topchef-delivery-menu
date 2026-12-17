import json

import httpx
from fastapi.testclient import TestClient

from backend.main import create_app


def test_restaurant_order_flow(tmp_path):
    calls = []
    availability = "offline"

    def restaurant(request):
        nonlocal availability
        path = request.url.path
        calls.append((request.method, path))
        if path == "/auth/login":
            assert request.url.params["role"] == "delivery"
            assert json.loads(request.content) == {"username": "captain", "password": "test"}
            return httpx.Response(200, json={"access_token": "upstream-token", "role": "delivery"})
        assert request.headers["authorization"] == "Bearer upstream-token"
        if path == "/delivery/me":
            return httpx.Response(200, json={"id": 21, "name": "Captain", "role": "delivery", "availability": availability})
        if path == "/delivery/me/availability":
            assert request.method == "PATCH"
            availability = json.loads(request.content)["availability"]
            return httpx.Response(200, json={"availability": availability})
        if path == "/delivery/orders":
            if request.url.params.get("outcome") == "failed":
                assert request.url.params["view"] == "history"
                return httpx.Response(200, json={"orders": [{"order_id": "42", "status": "returned"}], "next_offset": None})
            assert request.url.params["view"] == "active"
            return httpx.Response(200, json={"orders": [{"order_id": "42", "status": "ready"}], "next_offset": None})
        if path.endswith("/pickup"):
            assert json.loads(request.content) == {"attempt": 2}
            return httpx.Response(200, json={"order_id": "42", "status": "out_for_delivery"})
        if path.endswith("/deliver"):
            assert json.loads(request.content) == {"cash_collected": True, "attempt": 2}
            return httpx.Response(200, json={"order_id": "42", "status": "delivered"})
        if path.endswith("/fail"):
            assert json.loads(request.content) == {"reason": "closed", "attempt": 1}
            return httpx.Response(200, json={"order_id": "42", "status": "awaiting_return"})
        if path == "/auth/logout":
            assert request.url.params["close_shift"] == "false"
            assert availability == "offline"
            return httpx.Response(204)
        raise AssertionError(path)

    app = create_app(tmp_path / "delivery.db", restaurant_base="https://restaurant.test",
                     transport=httpx.MockTransport(restaurant))
    with TestClient(app) as client:
        base = "/api/v1"
        login = client.post(f"{base}/auth/login", json={"username": "captain", "password": "test"})
        assert login.status_code == 200
        headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
        assert client.get(f"{base}/orders", headers=headers).json()["orders"][0]["status"] == "ready"
        assert client.post(f"{base}/orders/42/pickup", headers=headers, json={"attempt": 2}).json()["status"] == "out_for_delivery"
        assert client.post(f"{base}/orders/42/deliver", headers=headers, json={"cash_collected": True, "attempt": 2}).json()["status"] == "delivered"
        assert client.patch(f"{base}/me/availability", headers=headers, json={"availability": "break"}).status_code == 200
        assert client.get(f"{base}/me", headers=headers).json()["availability"] == "break"
        assert client.post(f"{base}/orders/42/fail", headers=headers, json={"reason": "closed", "attempt": 1}).json()["status"] == "awaiting_return"
        assert client.get(f"{base}/orders?view=history&outcome=failed", headers=headers).json()["orders"][0]["status"] == "returned"
        assert client.post(f"{base}/auth/logout", headers=headers).status_code == 204
    assert ("POST", "/delivery/orders/42/deliver") in calls
    assert ("POST", "/delivery/orders/42/fail") in calls


def test_restaurant_rejections_are_not_replaced_by_local_data(tmp_path):
    responses = [
        httpx.Response(200, json={"access_token": "cashier", "role": "cashier"}),
        httpx.Response(403, json={"detail": "Not a captain"}),
        httpx.Response(503, json={"detail": "internal"}),
    ]
    app = create_app(tmp_path / "delivery.db", restaurant_base="https://restaurant.test",
                     transport=httpx.MockTransport(lambda _: responses.pop(0)))
    with TestClient(app) as client:
        login = client.post("/api/v1/auth/login", json={"username": "cashier", "password": "test"})
        assert login.status_code == 403
        headers = {"Authorization": "Bearer token"}
        assert client.get("/api/v1/orders", headers=headers).status_code == 403
        unavailable = client.get("/api/v1/orders", headers=headers)
        assert unavailable.status_code == 502
        assert "internal" not in unavailable.text


def test_registration_is_forwarded_without_a_captain_session(tmp_path):
    token = "a" * 43
    form = {"email": "captain@example.com", "full_name": "Test Captain", "phone": "01000000000", "password": "Password123"}

    def restaurant(request):
        assert "authorization" not in request.headers
        path = request.url.path
        data = json.loads(request.content)
        if path == "/delivery-registration/start":
            assert data == form
            return httpx.Response(201, json={"request_token": token, "expires_in": 600})
        assert data["request_token"] == token
        if path == "/delivery-registration/verify":
            assert data["code"] == "012345"
            return httpx.Response(200, json={"status": "pending"})
        assert path == "/delivery-registration/status"
        return httpx.Response(200, json={"status": "approved"})

    app = create_app(tmp_path / "delivery.db", restaurant_base="https://restaurant.test",
                     transport=httpx.MockTransport(restaurant))
    with TestClient(app) as client:
        assert client.post("/api/v1/registration/start", json=form).status_code == 201
        assert client.post("/api/v1/registration/verify", json={"request_token": token, "code": "012345"}).json() == {
            "status": "pending",
        }
        assert client.post("/api/v1/registration/status", json={"request_token": token}).json() == {"status": "approved"}


def test_connected_remittance_uses_restaurant_balance_and_version(tmp_path):
    form = {"amount_piastres": 71000, "request_key": "3c09d143-0894-49a5-8b56-f7ad45c19f20"}

    def restaurant(request):
        assert request.headers["authorization"] == "Bearer captain-token"
        if request.url.path == "/delivery/finances/summary":
            return httpx.Response(200, json={"balance_piastres": 90000, "orders": [], "requests": []})
        if request.url.path == "/delivery/remittances":
            assert request.method == "POST" and json.loads(request.content) == form
            return httpx.Response(201, json={"id": 12, "status": "pending", "version": 1})
        assert request.url.path == "/delivery/remittances/12" and request.method == "PATCH"
        assert json.loads(request.content) == {"amount_piastres": 70000, "version": 2}
        return httpx.Response(200, json={"id": 12, "status": "pending", "version": 3})

    app = create_app(tmp_path / "delivery.db", restaurant_base="https://restaurant.test",
                     transport=httpx.MockTransport(restaurant))
    with TestClient(app) as client:
        headers = {"Authorization": "Bearer captain-token"}
        assert client.get("/api/v1/finances/summary", headers=headers).json()["balance_piastres"] == 90000
        submitted = client.post("/api/v1/remittances", headers=headers, json=form)
        assert submitted.status_code == 201
        updated = client.patch("/api/v1/remittances/12", headers=headers, json={"amount_piastres": 70000, "version": 2})
        assert updated.json()["version"] == 3
