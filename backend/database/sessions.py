"""Transactional persistence helpers for study-session state transitions."""

from datetime import datetime, timezone

from backend.database.connection import database_connection


def _timestamp(value=None):
    value = value or datetime.now(timezone.utc)
    if isinstance(value, str):
        return value
    return value.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _seconds_between(start, end):
    start_dt = datetime.fromisoformat(start.replace("Z", "+00:00"))
    end_dt = datetime.fromisoformat(end.replace("Z", "+00:00"))
    return max(0, int((end_dt - start_dt).total_seconds()))


def start_session(database_path, now=None):
    """Persist a new running session; the database enforces a single open session."""
    timestamp = _timestamp(now)
    with database_connection(database_path) as connection:
        cursor = connection.execute(
            "INSERT INTO study_sessions "
            "(status, started_at, current_segment_started_at, accumulated_seconds, created_at, updated_at) "
            "VALUES ('active', ?, ?, 0, ?, ?)",
            (timestamp, timestamp, timestamp, timestamp),
        )
        return cursor.lastrowid


def pause_session(database_path, session_id, now=None):
    """Accumulate the current segment and persist the paused state."""
    timestamp = _timestamp(now)
    with database_connection(database_path) as connection:
        row = connection.execute(
            "SELECT status, current_segment_started_at, accumulated_seconds "
            "FROM study_sessions WHERE id = ?", (session_id,),
        ).fetchone()
        if row is None or row["status"] != "active" or row["current_segment_started_at"] is None:
            raise ValueError("Session is not running")
        total = row["accumulated_seconds"] + _seconds_between(row["current_segment_started_at"], timestamp)
        connection.execute(
            "UPDATE study_sessions SET status='paused', paused_at=?, current_segment_started_at=NULL, "
            "accumulated_seconds=?, updated_at=? WHERE id=?",
            (timestamp, total, timestamp, session_id),
        )


def resume_session(database_path, session_id, now=None):
    """Start a new running segment without changing accumulated duration."""
    timestamp = _timestamp(now)
    with database_connection(database_path) as connection:
        cursor = connection.execute(
            "UPDATE study_sessions SET status='active', paused_at=NULL, current_segment_started_at=?, "
            "updated_at=? WHERE id=? AND status='paused'",
            (timestamp, timestamp, session_id),
        )
        if cursor.rowcount != 1:
            raise ValueError("Session is not paused")


def stop_session(database_path, session_id, now=None):
    """Stop a session, adding elapsed time only when it was running."""
    timestamp = _timestamp(now)
    with database_connection(database_path) as connection:
        row = connection.execute(
            "SELECT status, current_segment_started_at, accumulated_seconds "
            "FROM study_sessions WHERE id = ?", (session_id,),
        ).fetchone()
        if row is None or row["status"] not in ("active", "paused"):
            raise ValueError("Session is not open")
        total = row["accumulated_seconds"]
        if row["status"] == "active" and row["current_segment_started_at"]:
            total += _seconds_between(row["current_segment_started_at"], timestamp)
        connection.execute(
            "UPDATE study_sessions SET status='stopped', stopped_at=?, current_segment_started_at=NULL, "
            "accumulated_seconds=?, updated_at=? WHERE id=?",
            (timestamp, total, timestamp, session_id),
        )


def get_open_session(database_path):
    """Read the persisted active/paused state for recovery after a process restart."""
    with database_connection(database_path) as connection:
        return connection.execute(
            "SELECT * FROM study_sessions WHERE status IN ('active', 'paused')"
        ).fetchone()