"""HTTP endpoints for historical study statistics."""

from flask import Blueprint, current_app, jsonify, request

from backend.services import statistics_service

statistics_blueprint = Blueprint("statistics", __name__, url_prefix="/api/statistics")


def _error(error):
    return jsonify(success=False, error=str(error)), 400


def _database_path():
    return current_app.config["DATABASE_PATH"]


@statistics_blueprint.get("/today")
def today():
    try:
        result = statistics_service.today(
            _database_path(), reporting_timezone=current_app.config["REPORTING_TIMEZONE"]
        )
    except statistics_service.StatisticsError as error:
        return _error(error)
    return jsonify(success=True, statistics=result)


@statistics_blueprint.get("/day")
def day():
    try:
        result = statistics_service.daily(
            _database_path(), request.args.get("date"),
            reporting_timezone=current_app.config["REPORTING_TIMEZONE"],
        )
    except statistics_service.StatisticsError as error:
        return _error(error)
    return jsonify(success=True, statistics=result)


@statistics_blueprint.get("/week")
def week():
    try:
        result = statistics_service.weekly(
            _database_path(), request.args.get("date"),
            reporting_timezone=current_app.config["REPORTING_TIMEZONE"],
        )
    except statistics_service.StatisticsError as error:
        return _error(error)
    return jsonify(success=True, statistics=result)


@statistics_blueprint.get("/month")
def month():
    try:
        year_value = request.args.get("year")
        month_value = request.args.get("month")
        if year_value is None or month_value is None:
            raise statistics_service.StatisticsError("year and month are required")
        year = int(year_value) if year_value is not None else None
        month = int(month_value) if month_value is not None else None
        result = statistics_service.monthly(
            _database_path(), year, month,
            reporting_timezone=current_app.config["REPORTING_TIMEZONE"],
        )
    except (ValueError, statistics_service.StatisticsError) as error:
        return _error(error)
    return jsonify(success=True, statistics=result)


@statistics_blueprint.get("/range")
def date_range():
    try:
        result = statistics_service.date_range(
            _database_path(), request.args.get("start_date"), request.args.get("end_date"),
            reporting_timezone=current_app.config["REPORTING_TIMEZONE"],
        )
    except statistics_service.StatisticsError as error:
        return _error(error)
    return jsonify(success=True, statistics=result)