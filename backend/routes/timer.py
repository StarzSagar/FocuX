"""REST API routes for stopwatch control, status, and history."""

import sqlite3

from flask import Blueprint, current_app, jsonify, request

from backend.services import timer_service

timer_blueprint = Blueprint("timer", __name__, url_prefix="/api/timer")


def _database_path():
    return current_app.config["DATABASE_PATH"]


def _error_response(error):
    return jsonify({"success": False, "error": str(error)}), error.status_code


@timer_blueprint.errorhandler(timer_service.TimerError)
def handle_timer_error(error):
    return _error_response(error)


@timer_blueprint.post("/start")
def start():
    try:
        session = timer_service.start(_database_path())
    except timer_service.TimerError as error:
        return _error_response(error)
    except sqlite3.IntegrityError:
        return jsonify(success=False, error="A study session is already active or paused"), 409
    return jsonify(success=True, session=session), 201


@timer_blueprint.post("/pause")
def pause():
    try:
        return jsonify(success=True, session=timer_service.pause(_database_path())), 200
    except timer_service.TimerError as error:
        return _error_response(error)


@timer_blueprint.post("/resume")
def resume():
    try:
        return jsonify(success=True, session=timer_service.resume(_database_path())), 200
    except timer_service.TimerError as error:
        return _error_response(error)


@timer_blueprint.post("/stop")
def stop():
    try:
        return jsonify(success=True, session=timer_service.stop(_database_path())), 200
    except timer_service.TimerError as error:
        return _error_response(error)


@timer_blueprint.get("/status")
def status():
    return jsonify(success=True, timer=timer_service.status(
        _database_path(), reporting_timezone=current_app.config["REPORTING_TIMEZONE"]
    ))


@timer_blueprint.get("/history")
def history():
    try:
        limit = int(request.args.get("limit", "100"))
        offset = int(request.args.get("offset", "0"))
        if not 1 <= limit <= 500 or offset < 0:
            raise ValueError
    except ValueError:
        return jsonify(success=False, error="limit must be 1..500 and offset must be non-negative"), 400
    return jsonify(success=True, sessions=timer_service.history(_database_path(), limit, offset))


@timer_blueprint.get("/sessions")
def sessions():
    reporting_date = request.args.get("date")
    try:
        result = timer_service.sessions_for_date(
            _database_path(),
            reporting_date,
            reporting_timezone=current_app.config["REPORTING_TIMEZONE"],
        )
    except timer_service.TimerError as error:
        return _error_response(error)
    return jsonify(success=True, date=reporting_date, sessions=result)


@timer_blueprint.patch("/sessions/<int:session_id>")
def rename_session(session_id):
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != {"name"}:
        return jsonify(success=False, error="request body must contain only a name"), 400
    try:
        session = timer_service.rename_session(_database_path(), session_id, body["name"])
    except timer_service.TimerError as error:
        return _error_response(error)
    return jsonify(success=True, session=session)


@timer_blueprint.delete("/sessions/<int:session_id>")
def delete_session(session_id):
    try:
        timer_service.delete_session(_database_path(), session_id)
    except timer_service.TimerError as error:
        return _error_response(error)
    return jsonify(success=True, deleted_id=session_id)