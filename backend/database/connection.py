"""SQLite connection and initialization helpers."""

import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Union

PathLike = Union[str, Path]


def get_connection(database_path: PathLike) -> sqlite3.Connection:
    """Open a SQLite connection with foreign keys and a modest lock wait.

    The caller owns this connection and must commit/rollback and close it. Prefer
    ``database_connection`` for scoped work that should commit atomically.
    """
    path = Path(database_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(str(path), timeout=5.0)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


@contextmanager
def database_connection(database_path: PathLike):
    """Yield a connection that commits on success, rolls back on error, and closes."""
    connection = get_connection(database_path)
    try:
        yield connection
    except Exception:
        connection.rollback()
        raise
    else:
        connection.commit()
    finally:
        connection.close()


def initialize_database(database_path: PathLike, schema_path: PathLike = None) -> None:
    """Apply pending numbered schema migrations without replacing user data."""
    if schema_path is None:
        schema_path = Path(__file__).with_name("schema.sql")
    schema_path = Path(schema_path)
    migrations = {
        1: schema_path,
        2: schema_path.with_name("migration_002.sql"),
        3: schema_path.with_name("migration_003.sql"),
        4: schema_path.with_name("migration_004.sql"),
    }
    connection = get_connection(database_path)
    try:
        connection.execute("BEGIN IMMEDIATE")
        connection.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations "
            "(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)"
        )
        current_version = connection.execute(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations"
        ).fetchone()[0]
        for version in range(current_version + 1, max(migrations) + 1):
            migration = migrations[version]
            for statement in _split_sql_statements(migration.read_text(encoding="utf-8")):
                connection.execute(statement)
            applied_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            connection.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
                (version, applied_at),
            )
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def _split_sql_statements(script: str):
    """Split SQL using SQLite's parser so multiline statements stay intact."""
    statements = []
    buffer = ""
    for line in script.splitlines():
        if line.lstrip().startswith("--"):
            continue
        buffer += line + "\n"
        if sqlite3.complete_statement(buffer):
            statement = buffer.strip()
            if statement:
                statements.append(statement)
            buffer = ""
    if buffer.strip():
        raise ValueError("Incomplete SQL statement in schema migration")
    return statements