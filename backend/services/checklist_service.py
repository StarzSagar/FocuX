"""Local SQLite persistence for date-scoped daily checklist tasks."""

from datetime import date, datetime, timezone

from backend.database.connection import database_connection


class ChecklistError(Exception):
    """Base checklist validation/not-found error with HTTP status metadata."""

    status_code = 400


class ChecklistNotFound(ChecklistError):
    status_code = 404


def _date_text(value):
    if not isinstance(value, str):
        raise ChecklistError("date must be a valid YYYY-MM-DD date")
    try:
        parsed = date.fromisoformat(value)
    except ValueError as error:
        raise ChecklistError("date must be a valid YYYY-MM-DD date") from error
    if parsed.isoformat() != value:
        raise ChecklistError("date must be a valid YYYY-MM-DD date")
    return value


def _timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _title(value):
    if not isinstance(value, str) or not value.strip():
        raise ChecklistError("title must not be empty or whitespace-only")
    return value.strip()


def list_tasks(database_path, checklist_date):
    checklist_date = _date_text(checklist_date)
    with database_connection(database_path) as db:
        rows = db.execute(
            "SELECT id, checklist_date, title, is_completed, created_at, updated_at, display_order "
            "FROM daily_checklist WHERE checklist_date=? ORDER BY display_order, id",
            (checklist_date,),
        ).fetchall()
        return [_serialize(row) for row in rows]


def _serialize(row):
    task = dict(row)
    task["is_completed"] = bool(task["is_completed"])
    return task


def create_task(database_path, checklist_date, title):
    checklist_date = _date_text(checklist_date)
    title = _title(title)
    timestamp = _timestamp()
    with database_connection(database_path) as db:
        db.execute("BEGIN IMMEDIATE")
        order = db.execute(
            "SELECT COALESCE(MAX(display_order), -1) + 1 FROM daily_checklist WHERE checklist_date=?",
            (checklist_date,),
        ).fetchone()[0]
        cursor = db.execute(
            "INSERT INTO daily_checklist(checklist_date,title,is_completed,created_at,updated_at,display_order) "
            "VALUES (?, ?, 0, ?, ?, ?)",
            (checklist_date, title, timestamp, timestamp, order),
        )
        return _serialize(db.execute("SELECT * FROM daily_checklist WHERE id=?", (cursor.lastrowid,)).fetchone())


def update_task(database_path, task_id, changes):
    if not isinstance(changes, dict) or not changes:
        raise ChecklistError("provide title and/or is_completed to update")
    unknown = set(changes) - {"title", "is_completed"}
    if unknown:
        raise ChecklistError("only title and is_completed can be updated")
    assignments = []
    values = []
    if "title" in changes:
        assignments.append("title=?")
        values.append(_title(changes["title"]))
    if "is_completed" in changes:
        completed = changes["is_completed"]
        if not isinstance(completed, bool):
            raise ChecklistError("is_completed must be a boolean")
        assignments.append("is_completed=?")
        values.append(int(completed))
    assignments.append("updated_at=?")
    values.append(_timestamp())
    values.append(task_id)
    with database_connection(database_path) as db:
        cursor = db.execute(
            f"UPDATE daily_checklist SET {', '.join(assignments)} WHERE id=?", values
        )
        if cursor.rowcount != 1:
            raise ChecklistNotFound("Checklist task was not found")
        return _serialize(db.execute("SELECT * FROM daily_checklist WHERE id=?", (task_id,)).fetchone())


def delete_task(database_path, task_id):
    with database_connection(database_path) as db:
        cursor = db.execute("DELETE FROM daily_checklist WHERE id=?", (task_id,))
        if cursor.rowcount != 1:
            raise ChecklistNotFound("Checklist task was not found")


def reorder_tasks(database_path, checklist_date, task_ids):
    checklist_date = _date_text(checklist_date)
    if not isinstance(task_ids, list) or any(type(task_id) is not int for task_id in task_ids):
        raise ChecklistError("task_ids must be an array of integer task IDs")
    if len(set(task_ids)) != len(task_ids):
        raise ChecklistError("task_ids must not contain duplicates")
    timestamp = _timestamp()
    with database_connection(database_path) as db:
        db.execute("BEGIN IMMEDIATE")
        rows = db.execute(
            "SELECT id FROM daily_checklist WHERE checklist_date=? ORDER BY display_order, id",
            (checklist_date,),
        ).fetchall()
        existing_ids = [row["id"] for row in rows]
        if set(task_ids) != set(existing_ids) or len(task_ids) != len(existing_ids):
            raise ChecklistError("task_ids must contain every task ID for the specified date exactly once")
        db.executemany(
            "UPDATE daily_checklist SET display_order=?, updated_at=? WHERE id=? AND checklist_date=?",
            [(order, timestamp, task_id, checklist_date) for order, task_id in enumerate(task_ids)],
        )
        ordered = db.execute(
            "SELECT * FROM daily_checklist WHERE checklist_date=? ORDER BY display_order, id",
            (checklist_date,),
        ).fetchall()
        return [_serialize(row) for row in ordered]