from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException


def restaurant_url(value: str) -> str:
    url = urlsplit(value)
    valid_scheme = url.scheme == "https" or (
        url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1", "::1"}
    )
    if not valid_scheme or not url.hostname or url.username or url.password or url.query or url.fragment:
        raise ValueError("DELIVERY_RESTAURANT_URL must use HTTPS (HTTP is allowed on localhost)")
    return value.rstrip("/") + "/"


class Restaurant:
    def __init__(self, client: httpx.Client):
        self.client = client

    def request(self, method: str, path: str, token: str | None = None, **kwargs):
        headers = kwargs.pop("headers", {})
        if token:
            headers["Authorization"] = f"Bearer {token}"
        try:
            response = self.client.request(method, path, headers=headers, **kwargs)
        except httpx.TimeoutException as exc:
            raise HTTPException(504, "Restaurant API timed out") from exc
        except httpx.RequestError as exc:
            raise HTTPException(502, "Restaurant API is unavailable") from exc
        if response.status_code == 204:
            return None
        if response.status_code >= 500 or 300 <= response.status_code < 400:
            raise HTTPException(502, "Restaurant API is unavailable")
        try:
            data = response.json()
        except ValueError as exc:
            raise HTTPException(502, "Invalid restaurant API response") from exc
        if not isinstance(data, dict):
            raise HTTPException(502, "Invalid restaurant API response")
        if response.status_code >= 400:
            detail = data.get("detail")
            raise HTTPException(response.status_code, detail if isinstance(detail, str) else "Restaurant rejected the request")
        return data

    def login(self, username: str, password: str) -> dict:
        data = self.request(
            "POST", "auth/login", params={"role": "delivery"}, json={"username": username, "password": password},
        )
        if not data or data.get("role") != "delivery":
            raise HTTPException(403, "This account is not a captain")
        token = data.get("access_token")
        if not isinstance(token, str) or not token:
            raise HTTPException(502, "Invalid restaurant sign-in response")
        return {"access_token": token, "token_type": "bearer"}

    def profile(self, token: str) -> dict:
        data = self.request("GET", "delivery/me", token)
        if not data or type(data.get("id")) is not int or data.get("role") != "delivery":
            raise HTTPException(502, "Invalid restaurant captain profile")
        return data


def restaurant_order_id(order_id: str) -> int:
    if not order_id.isascii() or not order_id.isdecimal() or len(order_id) > 10:
        raise HTTPException(404, "Order not found")
    return int(order_id)
