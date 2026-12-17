import hashlib
import hmac
import os
import secrets
import sqlite3
from contextlib import contextmanager
from pathlib import Path


def database_path() -> Path:
    return Path(os.environ.get("DELIVERY_DB", Path(__file__).parent / "data" / "delivery.sqlite3"))


def initialize(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with connection(path) as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS captains (
                id INTEGER PRIMARY KEY,
                username TEXT NOT NULL COLLATE NOCASE UNIQUE,
                name TEXT NOT NULL,
                branch TEXT NOT NULL,
                vehicle TEXT NOT NULL,
                password_salt TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                availability TEXT NOT NULL DEFAULT 'offline'
                    CHECK (availability IN ('online', 'break', 'offline'))
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                captain_id INTEGER NOT NULL REFERENCES captains(id),
                expires_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS assignments (
                order_id TEXT PRIMARY KEY,
                captain_id INTEGER NOT NULL REFERENCES captains(id),
                customer_name TEXT NOT NULL,
                customer_phone TEXT NOT NULL,
                customer_address TEXT NOT NULL,
                notes TEXT NOT NULL,
                items_json TEXT NOT NULL,
                payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'instapay', 'wallet')),
                amount_due_piastres INTEGER NOT NULL CHECK (amount_due_piastres >= 0),
                delivery_fee_piastres INTEGER NOT NULL CHECK (delivery_fee_piastres >= 0),
                restaurant_due_piastres INTEGER NOT NULL CHECK (restaurant_due_piastres >= 0),
                assigned_at TEXT NOT NULL,
                ready_at TEXT,
                picked_up_at TEXT,
                delivered_at TEXT,
                cash_collected_piastres INTEGER CHECK (cash_collected_piastres >= 0)
            );
            CREATE INDEX IF NOT EXISTS assignments_captain
                ON assignments (captain_id, assigned_at, order_id);
            CREATE TABLE IF NOT EXISTS failed_deliveries (
                order_id TEXT PRIMARY KEY REFERENCES assignments(order_id),
                failed_at TEXT NOT NULL,
                failure_reason TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions (expires_at);
        """)


@contextmanager
def connection(path: Path, *, write: bool = False):
    db = sqlite3.connect(path, timeout=5)
    db.row_factory = sqlite3.Row
    try:
        db.execute("PRAGMA foreign_keys = ON")
        with db:
            if write:
                db.execute("BEGIN IMMEDIATE")
            yield db
    finally:
        db.close()


def password_hash(password: str, salt: str) -> str:
    return hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=16384, r=8, p=1).hex()


def password_matches(password: str, salt: str, expected: str) -> bool:
    return hmac.compare_digest(password_hash(password, salt), expected)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def create_captain(db, username: str, name: str, branch: str, vehicle: str, password: str) -> int:
    salt = secrets.token_hex(16)
    return db.execute(
        "INSERT INTO captains (username, name, branch, vehicle, password_salt, password_hash) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (username, name, branch, vehicle, salt, password_hash(password, salt)),
    ).lastrowid
