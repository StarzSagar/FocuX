"""Business logic for stopwatch session state and time calculations."""

from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from backend.database.connection import database_connection


class TimerError(Exception):
    """Base exception carrying an HTTP-friendly status and message."""

    status_code = 400


class InvalidTransition(TimerError):
    """Raised when a requested action does not match the stored session state."""

    status_code = 409


class LegacyActiveSession(TimerError):
    """An active legacy row has no segment start and cannot be timed accurately."""

    status_code = 409


class SessionNotFound(TimerError):
    """A requested session does not exist."""

    status_code = 404


class OpenSessionDeletion(TimerError):
    """An active or paused timer session cannot be deleted."""

    status_code = 409


def _now_utc():
    return datetime.now(timezone.utc)


def _get_now():
    """Clock seam for deterministic service tests."""
    return _now_utc()


def _iso(value):
    """Normalize a timezone-aware datetime to canonical UTC ISO 8601 text."""
    return value.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _parse(value):
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("Stored timestamp is missing a timezone")
    return parsed.astimezone(timezone.utc)


def _elapsed(start, end):
    return max(0, int((_parse(end) - _parse(start)).total_seconds()))


def _session_name(value):
    if not isinstance(value, str) or not value.strip():
        raise TimerError("name must not be empty or whitespace-only")
    return value.strip()


def _reporting_day(value):
    if not isinstance(value, str):
        raise TimerError("date must be a valid YYYY-MM-DD date")
    try:
        parsed = date.fromisoformat(value)
    except ValueError as error:
        raise TimerError("date must be a valid YYYY-MM-DD date") from error
    if parsed.isoformat() != value:
        raise TimerError("date must be a valid YYYY-MM-DD date")
    return parsed


def _merged_duration(intervals):
    if not intervals:
        return 0
    intervals.sort(key=lambda interval: interval[0])
    start, end = intervals[0]
    duration = 0
    for next_start, next_end in intervals[1:]:
        if next_start <= end:
            end = max(end, next_end)
        else:
            duration += int((end - start).total_seconds())
            start, end = next_start, next_end
    return duration + int((end - start).total_seconds())


def _record(row, now):
    data = dict(row)
    focus = data["accumulated_seconds"]
    if data["status"] == "active" and data["current_segment_started_at"]:
        focus += _elapsed(data["current_segment_started_at"], now)
    data["current_focus_seconds"] = focus
    return data


def start(database_path):
    timestamp = _iso(_get_now())
    try:
        with database_connection(database_path) as db:
            db.execute("BEGIN IMMEDIATE")
            cursor = db.execute(
                "INSERT INTO study_sessions "
                "(status, started_at, current_segment_started_at, accumulated_seconds, created_at, updated_at) "
                "VALUES ('active', ?, ?, 0, ?, ?)",
                (timestamp, timestamp, timestamp, timestamp),
            )
            row = db.execute("SELECT * FROM study_sessions WHERE id=?", (cursor.lastrowid,)).fetchone()
            result = _record(row, timestamp)
    except Exception as error:
        if "ux_study_sessions_one_open" in str(error) or "UNIQUE constraint failed" in str(error):
            raise InvalidTransition("A study session is already active or paused") from error
        raise
    return result


def _transition(database_path, action):
    """Serialize check-and-write transitions using a single IMMEDIATE transaction."""
    timestamp = _iso(_get_now())
    with database_connection(database_path) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT * FROM study_sessions WHERE status IN ('active', 'paused')"
        ).fetchone()
        if action == "pause":
            if row is None or row["status"] != "active":
                raise InvalidTransition("No active study session to pause")
            segment_start = row["current_segment_started_at"]
            if segment_start is None:
                raise LegacyActiveSession("Active legacy session has no running-segment timestamp; it was left unchanged")
            accumulated = row["accumulated_seconds"] + _elapsed(segment_start, timestamp)
            db.execute(
                "INSERT INTO study_session_segments(session_id, started_at, ended_at, duration_seconds) "
                "VALUES (?, ?, ?, ?)",
                (row["id"], segment_start, timestamp, _elapsed(segment_start, timestamp)),
            )
            db.execute(
                "UPDATE study_sessions SET status='paused', paused_at=?, current_segment_started_at=NULL, "
                "accumulated_seconds=?, updated_at=? WHERE id=? AND status='active'",
                (timestamp, accumulated, timestamp, row["id"]),
            )
        elif action == "resume":
            if row is None or row["status"] != "paused":
                raise InvalidTransition("No paused study session to resume")
            db.execute(
                "UPDATE study_sessions SET status='active', paused_at=NULL, current_segment_started_at=?, "
                "updated_at=? WHERE id=? AND status='paused'",
                (timestamp, timestamp, row["id"]),
            )
        elif action == "stop":
            if row is None:
                raise InvalidTransition("No active or paused study session to stop")
            accumulated = row["accumulated_seconds"]
            if row["status"] == "active":
                if row["current_segment_started_at"] is None:
                    raise LegacyActiveSession("Active legacy session has no running-segment timestamp; it was left unchanged")
                segment_duration = _elapsed(row["current_segment_started_at"], timestamp)
                accumulated += segment_duration
                db.execute(
                    "INSERT INTO study_session_segments(session_id, started_at, ended_at, duration_seconds) "
                    "VALUES (?, ?, ?, ?)",
                    (row["id"], row["current_segment_started_at"], timestamp, segment_duration),
                )
            db.execute(
                "UPDATE study_sessions SET status='stopped', stopped_at=?, current_segment_started_at=NULL, "
                "accumulated_seconds=?, updated_at=? WHERE id=? AND status IN ('active', 'paused')",
                (timestamp, accumulated, timestamp, row["id"]),
            )
        else:
            raise ValueError(f"Unknown timer transition: {action}")
        updated = db.execute("SELECT * FROM study_sessions WHERE id=?", (row["id"],)).fetchone()
        return _record(updated, timestamp)


def pause(database_path):
    return _transition(database_path, "pause")


def resume(database_path):
    return _transition(database_path, "resume")


def stop(database_path):
    return _transition(database_path, "stop")


def status(database_path, now=None, reporting_timezone="Asia/Kolkata"):
    now = _iso(now or _get_now())
    try:
        reporting_zone = ZoneInfo(reporting_timezone)
    except (TypeError, ValueError, KeyError) as error:
        raise ValueError(f"Unknown reporting timezone: {reporting_timezone}") from error
    with database_connection(database_path) as db:
        row = db.execute(
            "SELECT * FROM study_sessions WHERE status IN ('active', 'paused')"
        ).fetchone()
        daily = 0
        local_now = _parse(now).astimezone(reporting_zone)
        day_start = datetime.combine(local_now.date(), datetime.min.time(), reporting_zone).astimezone(timezone.utc)
        day_end = datetime.combine(local_now.date() + timedelta(days=1), datetime.min.time(), reporting_zone).astimezone(timezone.utc)
        segments = db.execute(
            "SELECT seg.started_at, seg.ended_at FROM study_session_segments AS seg "
            "WHERE seg.ended_at > ? AND seg.ended_at <= ?",
            (_iso(day_start), now),
        ).fetchall()
        for segment in segments:
            overlap_start = max(_parse(segment["started_at"]), day_start)
            overlap_end = min(_parse(segment["ended_at"]), day_end, _parse(now))
            if overlap_end > overlap_start:
                daily += int((overlap_end - overlap_start).total_seconds())
        # A currently running segment is not yet a persisted completed segment.
        running_segment_start = row["current_segment_started_at"] if row and row["status"] == "active" else None
        if running_segment_start:
            overlap_start = max(_parse(running_segment_start), day_start)
            overlap_end = min(_parse(now), day_end)
            if overlap_end > overlap_start:
                daily += int((overlap_end - overlap_start).total_seconds())
        active = _record(row, now) if row else None
    return {
        "status": active["status"] if active else "idle",
        "session_id": active["id"] if active else None,
        "started_at": active["started_at"] if active else None,
        "accumulated_seconds": active["accumulated_seconds"] if active else 0,
        "current_focus_seconds": active["current_focus_seconds"] if active else 0,
        "total_daily_study_seconds": daily,
        "current_segment_started_at": active["current_segment_started_at"] if active else None,
    }


def history(database_path, limit=100, offset=0):
    with database_connection(database_path) as db:
        rows = db.execute(
            "SELECT * FROM study_sessions ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?",
            (limit, offset),
        ).fetchall()
        now = _iso(_get_now())
        return [_record(row, now) for row in rows]


def sessions_for_date(database_path, reporting_date, now=None, reporting_timezone="Asia/Kolkata"):
    """List sessions with time in a reporting date, clipping every interval to that day."""
    day = _reporting_day(reporting_date)
    instant = (now or _get_now()).astimezone(timezone.utc)
    try:
        reporting_zone = ZoneInfo(reporting_timezone)
    except (TypeError, ValueError, KeyError) as error:
        raise TimerError(f"Unknown reporting timezone: {reporting_timezone}") from error

    try:
        next_day = day + timedelta(days=1)
    except OverflowError as error:
        raise TimerError("date must be before 9999-12-31") from error
    day_start = datetime.combine(day, time.min, tzinfo=reporting_zone).astimezone(timezone.utc)
    day_end = datetime.combine(next_day, time.min, tzinfo=reporting_zone).astimezone(timezone.utc)
    effective_end = min(day_end, instant)
    start_text = _iso(day_start)
    end_text = _iso(effective_end)
    now_text = _iso(instant)
    has_elapsed_day = effective_end > day_start

    with database_connection(database_path) as db:
        rows = db.execute(
            "SELECT sess.*, "
            "EXISTS (SELECT 1 FROM study_session_segments AS any_seg "
            "       WHERE any_seg.session_id=sess.id) AS has_segments, "
            "day_seg.started_at AS segment_started_at, day_seg.ended_at AS segment_ended_at "
            "FROM study_sessions AS sess "
            "LEFT JOIN study_session_segments AS day_seg "
            "  ON day_seg.session_id=sess.id "
            " AND day_seg.started_at < ? AND day_seg.ended_at > ? "
            " AND (sess.status != 'stopped' OR sess.stopped_at IS NULL "
            "      OR day_seg.started_at < sess.stopped_at) "
            "WHERE day_seg.id IS NOT NULL "
            "   OR (? = 1 AND sess.status='active' "
            "       AND sess.current_segment_started_at IS NOT NULL "
            "       AND sess.current_segment_started_at < ?) "
            "   OR (sess.status='active' AND sess.started_at >= ? AND sess.started_at < ?) "
            "   OR (NOT EXISTS (SELECT 1 FROM study_session_segments AS any_seg "
            "                   WHERE any_seg.session_id=sess.id) "
            "       AND sess.started_at >= ? AND sess.started_at < ?) "
            "ORDER BY sess.started_at DESC, sess.id DESC",
            (
                end_text, start_text, int(has_elapsed_day), end_text,
                start_text, end_text, start_text, end_text,
            ),
        ).fetchall()

    sessions = {}
    intervals_by_session = {}
    for row in rows:
        session_id = row["id"]
        if session_id not in sessions:
            sessions[session_id] = row
            intervals_by_session[session_id] = []
        segment_start = row["segment_started_at"]
        segment_end = row["segment_ended_at"]
        if segment_start is not None and segment_end is not None:
            start = max(_parse(segment_start), day_start)
            end = min(_parse(segment_end), effective_end)
            if row["status"] == "stopped" and row["stopped_at"]:
                end = min(end, _parse(row["stopped_at"]))
            if end > start:
                intervals_by_session[session_id].append((start, end))

    result = []
    for session_id, row in sessions.items():
        intervals = intervals_by_session[session_id]
        running_segment_start = row["current_segment_started_at"]
        has_live_segment = row["status"] == "active" and running_segment_start is not None
        if has_live_segment and has_elapsed_day:
            start = max(_parse(running_segment_start), day_start)
            end = min(effective_end, instant)
            if end > start:
                intervals.append((start, end))

        has_segments = bool(row["has_segments"])
        legacy_unattributed = not has_segments and not has_live_segment
        contribution = None if legacy_unattributed else _merged_duration(intervals)
        full_session = None
        if has_segments or has_live_segment:
            full_session = int(row["accumulated_seconds"])
            if has_live_segment:
                full_session += _elapsed(running_segment_start, now_text)

        result.append({
            "id": session_id,
            "name": row["name"],
            "status": row["status"],
            "started_at": row["started_at"],
            "stopped_at": row["stopped_at"],
            "contribution_seconds": contribution,
            "full_session_seconds": full_session,
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "legacy_unattributed": legacy_unattributed,
        })
    return result


def rename_session(database_path, session_id, name):
    name = _session_name(name)
    with database_connection(database_path) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT * FROM study_sessions WHERE id=?", (session_id,)).fetchone()
        if row is None:
            raise SessionNotFound("Study session was not found")
        db.execute("UPDATE study_sessions SET name=? WHERE id=?", (name, session_id))
        return dict(db.execute("SELECT * FROM study_sessions WHERE id=?", (session_id,)).fetchone())


def delete_session(database_path, session_id):
    with database_connection(database_path) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT status FROM study_sessions WHERE id=?", (session_id,)
        ).fetchone()
        if row is None:
            raise SessionNotFound("Study session was not found")
        if row["status"] in ("active", "paused"):
            raise OpenSessionDeletion("Active or paused study sessions cannot be deleted")
        db.execute("DELETE FROM study_sessions WHERE id=?", (session_id,))