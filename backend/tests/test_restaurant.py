import json
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from io import BytesIO
from unittest.mock import Mock

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine, select

from backend import registration
from backend.main import create_app


@pytest.mark.parametrize(
    ("delivery_db", "expected_database"),
    [(None, "managed"), (" ", "managed"), ("postgresql://localhost/override", "override")],
)
def test_registration_engine_uses_managed_database_url(monkeypatch, delivery_db, expected_database):
    monkeypatch.setenv("DATABASE_URL", "postgresql://localhost/managed")
    monkeypatch.delenv("DELIVERY_DATABASE_URL", raising=False)
    if delivery_db is not None:
        monkeypatch.setenv("DELIVERY_DATABASE_URL", delivery_db)
    build_engine = Mock()
    monkeypatch.setattr(registration, "create_engine", build_engine)

    assert registration.registration_engine() is build_engine.return_value
    url = build_engine.call_args.args[0]
    assert url.database == expected_database
    assert url.drivername == "postgresql+psycopg"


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
            availability = "online"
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
        assert calls == [("POST", "/auth/login")]
        headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
        assert client.get(f"{base}/me", headers=headers).json()["availability"] == "online"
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


def test_private_captain_profile_and_attempt_destination_use_delivery_storage(tmp_path):
    db = create_engine(f"sqlite:///{tmp_path / 'captain-data.db'}")
    registration.metadata.create_all(db)
    attempt = 1
    status = "ready"
    upstream_calls = []

    def restaurant(request):
        upstream_calls.append((request.method, request.url.path))
        captain = 21 if request.headers["authorization"] == "Bearer first" else 22
        if request.url.path == "/delivery/me":
            return httpx.Response(200, json={"id": captain, "name": "Captain", "role": "delivery"})
        if captain == 22:
            return httpx.Response(404, json={"detail": "Delivery order not found"})
        return httpx.Response(200, json={"captain_id": captain, "attempt": attempt, "status": status})

    app = create_app(tmp_path / "delivery.db", restaurant_base="https://restaurant.test",
                     transport=httpx.MockTransport(restaurant), registration_db=db)
    with TestClient(app) as client:
        first = {"Authorization": "Bearer first"}
        second = {"Authorization": "Bearer second"}
        img = BytesIO()
        Image.new("RGB", (32, 32), "red").save(img, "PNG")
        photo = b64encode(img.getvalue()).decode()
        values = {"display_name": "Captain One", "vehicle": "Bike", "photo": photo}
        assert client.put("/api/v1/me/profile", json=values).status_code == 401
        saved = client.put("/api/v1/me/profile", headers=first, json=values).json()
        assert saved["display_name"] == "Captain One" and saved["photo"].startswith("/9j/")
        assert client.get("/api/v1/me", headers=first).json()["captain_profile"] == saved
        assert client.get("/api/v1/me", headers=second).json()["captain_profile"]["photo"] is None
        assert client.put("/api/v1/me/profile", headers=first, json={**values, "photo": "not an image"}).status_code == 422
        assert client.put("/api/v1/me/profile", headers=first, json={**values, "photo": None}).json()["photo"] is None

        order = "/api/v1/orders/42"
        pin = {"attempt": 1, "latitude": 30.59, "longitude": 31.50}
        assert client.put(f"{order}/destination", headers=first, json=pin).status_code == 409
        status = "out_for_delivery"
        assert client.put(f"{order}/destination", headers=second, json=pin).status_code == 404
        assert client.put(f"{order}/destination", headers=first, json={**pin, "latitude": 90.1}).status_code == 422
        result = client.put(f"{order}/destination", headers=first, json=pin)
        assert result.status_code == 200, result.text
        assert client.get(order, headers=first).json()["destination"] == result.json()
        attempt = 2
        assert client.get(order, headers=first).json()["destination"] is None
        assert client.put(f"{order}/destination", headers=first, json=pin).status_code == 409
    assert {method for method, _ in upstream_calls} == {"GET"}


@pytest.fixture
def registration_journey(tmp_path, monkeypatch):
    form = {"email": "captain@example.com", "full_name": "Test Captain", "phone": "01000000000", "password": "Password123"}
    key = "test-registration-key-not-a-production-secret"
    monkeypatch.setenv("DELIVERY_REGISTRATION_SECRET", key)
    db = create_engine(f"sqlite:///{tmp_path / 'registrations.db'}")
    registration.metadata.create_all(db)
    calls = []
    failures = {}
    accounts = {}

    def restaurant(request):
        assert "authorization" not in request.headers
        assert request.headers["X-Delivery-Registration-Key"] == key
        path = request.url.path
        data = json.loads(request.content)
        calls.append((path, data))
        if path.endswith("/email") and path not in failures:
            assert set(data) == {"email", "code"}
            return httpx.Response(200, json={"status": "sent"})
        if path.endswith("/account"):
            if failures.get(path) == 409:
                return httpx.Response(409, json={"detail": "Existing account"})
            accounts.setdefault(data["registration_id"], len(accounts) + 1)
            if failures.get(path) == 504:
                raise httpx.ReadTimeout("lost response after account creation", request=request)
            return httpx.Response(200, json={"user_id": accounts[data["registration_id"]]})
        return httpx.Response(failures[path])

    app = create_app(tmp_path / "delivery.db", restaurant_base="https://restaurant.test",
                     transport=httpx.MockTransport(restaurant), registration_db=db)
    with TestClient(app) as client:
        yield client, db, form, calls, failures, accounts, {"X-Delivery-Registration-Key": key}


@pytest.mark.parametrize("outcome", ["approved", "rejected"])
def test_registration_verifies_locally_and_only_provisions_on_approval(registration_journey, outcome):
    client, db, form, calls, _, accounts, service = registration_journey
    path = "/api/v1/registration"
    queue = "/internal/registrations"
    start = client.post(f"{path}/start", json=form)
    assert start.status_code == 201, start.text
    token = {"request_token": start.json()["request_token"]}
    assert set(start.json()) == {"request_token", "expires_in"}
    code = calls[0][1]["code"]
    wrong = "000000" if code != "000000" else "000001"
    assert client.get(queue).status_code == 403
    assert client.get(queue, headers=service).json()["requests"] == []
    assert client.post(f"{path}/verify", json={**token, "code": wrong}).status_code == 422
    assert client.post(f"{path}/verify", json={**token, "code": code}).json() == {"status": "pending"}
    assert client.post(f"{path}/status", json=token).json() == {"status": "pending"}
    duplicate = client.post(f"{path}/start", json=form)
    assert duplicate.status_code == 409
    assert duplicate.json()["detail"] == "بعت طلب تسجيل بالبيانات دي قبل كده"
    assert len(calls) == 1
    item = client.get(queue, headers=service).json()["requests"][0]
    assert set(item) == {"id", "email", "full_name", "phone"}
    decision = f"{queue}/{item['id']}/decision"
    payload = {"outcome": outcome, "admin_id": 7}
    assert client.post(decision, json=payload).status_code == 403
    for _ in range(2):
        assert client.post(decision, headers=service, json=payload).json() == {"status": outcome}
    assert client.post(f"{path}/status", json=token).json() == {"status": outcome}
    expected = ["/internal/delivery-registration/email"]
    if outcome == "approved":
        expected.append("/internal/delivery-registration/account")
        assert accounts == {item["id"]: 1}
        assert "password" not in calls[-1][1]
    else:
        assert not accounts
    assert [call[0] for call in calls] == expected
    with db.connect() as conn:
        row = conn.execute(select(registration.registrations)).one()
        assert row.decided_by == 7 and row.password_hash is None and row.code_hash is None


@pytest.mark.parametrize("change", [{"full_name": "Updated Captain"}, {"password": "NewPassword123"}])
def test_captain_registration_replaces_pending_request_after_verification(registration_journey, monkeypatch, change):
    client, db, form, calls, _, accounts, service = registration_journey
    path = "/api/v1/registration"
    queue = "/internal/registrations"
    original = {"request_token": client.post(f"{path}/start", json=form).json()["request_token"]}
    assert client.post(f"{path}/verify", json={**original, "code": calls[-1][1]["code"]}).json() == {"status": "pending"}
    previous = client.get(queue, headers=service).json()["requests"][0]
    later = registration.now() + timedelta(minutes=2)
    monkeypatch.setattr(registration, "now", lambda: later)
    assert client.post(f"{path}/start", json=form).status_code == 409
    assert len(calls) == 1

    revised = {**form, **change}
    updated = {"request_token": client.post(f"{path}/start", json=revised).json()["request_token"]}
    assert client.get(queue, headers=service).json()["requests"] == [previous]
    assert client.post(f"{path}/verify", json={**updated, "code": calls[-1][1]["code"]}).json() == {"status": "pending"}

    assert client.post(f"{path}/status", json=original).json() == {"status": "superseded"}
    (current,) = client.get(queue, headers=service).json()["requests"]
    assert current["id"] != previous["id"] and current["full_name"] == revised["full_name"]
    approval = {"outcome": "approved", "admin_id": 7}
    assert client.post(f"{queue}/{previous['id']}/decision", headers=service, json=approval).status_code == 409
    assert client.post(f"{queue}/{current['id']}/decision", headers=service, json=approval).json() == {"status": "approved"}
    assert accounts == {current["id"]: 1}
    assert registration.bcrypt.checkpw(revised["password"].encode(), calls[-1][1]["password_hash"].encode())
    with db.connect() as conn:
        old = conn.execute(select(registration.registrations).where(registration.registrations.c.id == previous["id"])).one()
        assert old.password_hash is None and old.code_hash is None


def test_captain_registration_email_change_requires_both_codes(registration_journey):
    client, _, form, calls, _, accounts, service = registration_journey
    path = "/api/v1/registration"
    queue = "/internal/registrations"
    original = {"request_token": client.post(f"{path}/start", json=form).json()["request_token"]}
    assert client.post(f"{path}/verify", json={**original, "code": calls[-1][1]["code"]}).json() == {"status": "pending"}
    previous = client.get(queue, headers=service).json()["requests"][0]
    new_email = "new-captain@example.com"
    start = client.post(f"{path}/start", json={**form, "email": new_email})
    assert start.status_code == 201, start.text
    assert start.json()["status"] == "verify_old_email"
    updated = {"request_token": start.json()["request_token"]}
    assert [data["email"] for _, data in calls] == [form["email"], form["email"]]
    old_code = calls[-1][1]["code"]
    wrong = "000000" if old_code != "000000" else "000001"
    assert client.post(f"{path}/verify", json={**updated, "code": wrong}).status_code == 422
    assert len(calls) == 2
    assert client.post(f"{path}/verify", json={**updated, "code": old_code}).json() == {"status": "verify_new_email"}
    assert client.get(queue, headers=service).json()["requests"] == [previous]
    assert calls[-1][1]["email"] == new_email
    new_code = calls[-1][1]["code"]
    assert old_code != new_code
    assert client.post(f"{path}/verify", json={**updated, "code": old_code}).status_code == 422
    assert client.post(f"{path}/verify", json={**updated, "code": new_code}).json() == {"status": "pending"}
    (current,) = client.get(queue, headers=service).json()["requests"]
    assert current["id"] != previous["id"] and current["email"] == new_email
    assert client.post(f"{path}/status", json=original).json() == {"status": "superseded"}
    assert accounts == {}


def test_late_code_cannot_put_older_submission_back_in_review(registration_journey, monkeypatch):
    client, _, form, calls, _, _, service = registration_journey
    path = "/api/v1/registration"
    first = client.post(f"{path}/start", json=form).json()
    first_code = calls[-1][1]["code"]
    later = registration.now() + timedelta(minutes=2)
    monkeypatch.setattr(registration, "now", lambda: later)
    second = client.post(f"{path}/start", json={**form, "full_name": "Most Recent Captain"}).json()
    assert client.post(f"{path}/verify", json={
        "request_token": second["request_token"], "code": calls[-1][1]["code"],
    }).json() == {"status": "pending"}
    assert client.post(f"{path}/verify", json={
        "request_token": first["request_token"], "code": first_code,
    }).json() == {"status": "superseded"}
    (current,) = client.get("/internal/registrations", headers=service).json()["requests"]
    assert current["full_name"] == "Most Recent Captain"


def test_failed_new_email_delivery_preserves_the_original_request(registration_journey):
    client, db, form, calls, failures, _, service = registration_journey
    path = "/api/v1/registration"
    original = {"request_token": client.post(f"{path}/start", json=form).json()["request_token"]}
    assert client.post(f"{path}/verify", json={**original, "code": calls[-1][1]["code"]}).json() == {"status": "pending"}
    updated = {"request_token": client.post(f"{path}/start", json={
        **form, "email": "new-captain@example.com",
    }).json()["request_token"]}
    failures["/internal/delivery-registration/email"] = 503

    response = client.post(f"{path}/verify", json={**updated, "code": calls[-1][1]["code"]})
    assert response.status_code == 502
    (current,) = client.get("/internal/registrations", headers=service).json()["requests"]
    assert current["email"] == form["email"]
    assert client.post(f"{path}/status", json=updated).status_code == 410
    with db.connect() as conn:
        failed = conn.execute(select(registration.registrations).where(
            registration.registrations.c.id == registration.digest(updated["request_token"]),
        )).one()
        assert failed.password_hash is None and failed.code_hash is None


def test_approval_and_replacement_cannot_both_take_effect(registration_journey, monkeypatch):
    client, _, form, calls, _, accounts, service = registration_journey
    path = "/api/v1/registration"
    queue = "/internal/registrations"
    original = {"request_token": client.post(f"{path}/start", json=form).json()["request_token"]}
    client.post(f"{path}/verify", json={**original, "code": calls[-1][1]["code"]}).raise_for_status()
    (previous,) = client.get(queue, headers=service).json()["requests"]
    later = registration.now() + timedelta(minutes=2)
    monkeypatch.setattr(registration, "now", lambda: later)
    updated = {"request_token": client.post(f"{path}/start", json={
        **form, "full_name": "Updated Captain",
    }).json()["request_token"]}
    code = calls[-1][1]["code"]
    with ThreadPoolExecutor(max_workers=2) as pool:
        approve = pool.submit(client.post, f"{queue}/{previous['id']}/decision", headers=service,
                              json={"outcome": "approved", "admin_id": 7})
        replace = pool.submit(client.post, f"{path}/verify", json={**updated, "code": code})
        approval = approve.result()
        replacement = replace.result()

    requests = client.get(queue, headers=service).json()["requests"]
    if approval.status_code == 200:
        assert replacement.status_code == 409 or replacement.json() == {"status": "superseded"}
        assert requests == [] and accounts == {previous["id"]: 1}
    else:
        assert approval.status_code == 409, approval.text
        assert replacement.json() == {"status": "pending"}
        assert len(requests) == 1 and requests[0]["full_name"] == "Updated Captain"
        assert accounts == {}


def test_approval_recovers_a_lost_account_response(registration_journey):
    client, _, form, calls, failures, accounts, service = registration_journey
    path = "/api/v1/registration"
    token = {"request_token": client.post(f"{path}/start", json=form).json()["request_token"]}
    client.post(f"{path}/verify", json={**token, "code": calls[0][1]["code"]}).raise_for_status()
    item = client.get("/internal/registrations", headers=service).json()["requests"][0]
    decision = f"/internal/registrations/{item['id']}/decision"
    account_path = "/internal/delivery-registration/account"
    failures[account_path] = 504
    assert client.post(decision, headers=service, json={"outcome": "approved", "admin_id": 7}).status_code == 504
    assert client.post(f"{path}/status", json=token).json() == {"status": "pending"}
    assert client.post(decision, headers=service, json={"outcome": "rejected", "admin_id": 7}).status_code == 409
    failures.clear()
    assert client.post(decision, headers=service, json={"outcome": "approved", "admin_id": 7}).json() == {"status": "approved"}
    assert accounts == {item["id"]: 1}
    assert calls[1] == calls[2]


def test_expired_codes_and_failed_email_never_reach_admin_queue(registration_journey, monkeypatch):
    client, db, form, calls, failures, _, service = registration_journey
    path = "/api/v1/registration"
    failures["/internal/delivery-registration/email"] = 503
    failure = client.post(f"{path}/start", json=form)
    assert failure.status_code == 502 and "request_token" not in failure.json()
    failures.clear()
    started = client.post(f"{path}/start", json={**form, "email": "second@example.com"})
    token = {"request_token": started.json()["request_token"]}
    future = registration.now() + timedelta(minutes=11)
    monkeypatch.setattr(registration, "now", lambda: future)
    assert client.post(f"{path}/verify", json={**token, "code": calls[1][1]["code"]}).status_code == 410
    assert client.get("/internal/registrations", headers=service).json()["requests"] == []
    assert len(calls) == 2
    with db.connect() as conn:
        failed = conn.execute(select(registration.registrations).where(registration.registrations.c.status == "send_failed")).one()
        assert failed.code_hash is None and failed.password_hash is None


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
