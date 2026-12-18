import argparse
import getpass
import sqlite3
from pathlib import Path

from pydantic import ValidationError

from .assignments import LocalAssignment, load_local_assignment
from .captain_data import metadata
from .registration import registration_engine
from .store import connection, create_captain, database_path, initialize


def main() -> None:
    parser = argparse.ArgumentParser(description="Manage delivery registration schema and local development data")
    commands = parser.add_subparsers(dest="command", required=True)
    add = commands.add_parser("add-captain")
    add.add_argument("username")
    add.add_argument("--name", required=True)
    add.add_argument("--branch", required=True)
    add.add_argument("--vehicle", required=True)
    assignment = commands.add_parser("load-assignment")
    assignment.add_argument("username")
    assignment.add_argument("file", type=Path)
    commands.add_parser("migrate-registration", aliases=["migrate-delivery"],
                        help="Initialize registration and captain tables in the delivery PostgreSQL database")
    args = parser.parse_args()
    path = database_path()

    try:
        if args.command in {"migrate-registration", "migrate-delivery"}:
            engine = registration_engine()
            if engine is None:
                parser.error("DATABASE_URL (or DELIVERY_DATABASE_URL) is required")
            try:
                with engine.begin() as connection_for_migration:
                    metadata.create_all(connection_for_migration)
            finally:
                engine.dispose()
        elif args.command == "add-captain":
            password = getpass.getpass("Local captain password: ")
            if not 12 <= len(password) <= 256:
                parser.error("Password must have 12 to 256 characters")
            if not all(value.strip() for value in (args.username, args.name, args.branch, args.vehicle)):
                parser.error("Captain fields must not be blank")
            if len(args.username.strip()) > 100:
                parser.error("Username must be at most 100 characters")
            initialize(path)
            with connection(path, write=True) as db:
                captain_id = create_captain(
                    db, args.username.strip(), args.name.strip(), args.branch.strip(), args.vehicle.strip(), password,
                )
            print(f"Created local captain {captain_id}")
        else:
            data = LocalAssignment.model_validate_json(args.file.read_text(encoding="utf-8-sig"))
            initialize(path)
            with connection(path, write=True) as db:
                captain = db.execute("SELECT id FROM captains WHERE username = ?", (args.username.strip(),)).fetchone()
                if captain is None:
                    parser.error("Unknown local captain")
                load_local_assignment(db, captain["id"], data)
            print(f"Loaded local assignment {data.order_id}")
    except (OSError, ValidationError, ValueError, sqlite3.IntegrityError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
