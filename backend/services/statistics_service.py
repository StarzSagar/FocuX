"""Historical study statistics computed from recorded UTC session segments."""

import calendar
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from backend.config import Config
from backend.database.connection import database_connection

REPORTING_TIMEZONE = Config.REPORTING_TIMEZONE


class StatisticsError(ValueError):
    """Invalid statistics request parameters."""


def _now_utc():
    return datetime.now(timezone.utc)


def parse_date(value, field="date"):
    if not isinstance(value, str):
        raise StatisticsError(f"{field} must be a valid YYYY-MM-DD date")
    try:
        parsed = date.fromisoformat(value)
    except ValueError as error:
        raise StatisticsError(f"{field} must be a valid YYYY-MM-DD date") from error
    if parsed.isoformat() != value:
        raise StatisticsError(f"{field} must be a valid YYYY-MM-DD date")
    return parsed


def _utc_datetime(value):
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("Stored segment timestamp is missing a timezone")
    return parsed.astimezone(timezone.utc)


def _utc_iso(value):
    return value.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _day_start(day, reporting_zone):
    return datetime.combine(day, time.min, tzinfo=reporting_zone).astimezone(timezone.utc)


def _date_range_data(database_path, start_day, end_day, now=None, reporting_timezone=REPORTING_TIMEZONE):
    """Clip all relevant segments to local-day boundaries and aggregate in memory."""
    now_utc = (now or _now_utc()).astimezone(timezone.utc)
    try:
        reporting_zone = ZoneInfo(reporting_timezone)
    except (TypeError, ValueError, KeyError) as error:
        raise StatisticsError(f"Unknown reporting timezone: {reporting_timezone}") from error

    range_start = _day_start(start_day, reporting_zone)
    range_end = _day_start(end_day + timedelta(days=1), reporting_zone)
    effective_end = min(range_end, now_utc)

    intervals_by_day_session = defaultdict(lambda: defaultdict(list))
    completed_sessions = set()
    recorded_session_durations = {}

    with database_connection(database_path) as db:
        segments = db.execute(
            "SELECT seg.session_id, seg.started_at, seg.ended_at, sess.status, sess.stopped_at, "
            "(SELECT SUM(total.duration_seconds) FROM study_session_segments AS total "
            " WHERE total.session_id=seg.session_id) AS session_total_seconds "
            "FROM study_session_segments AS seg "
            "JOIN study_sessions AS sess ON sess.id=seg.session_id "
            "WHERE seg.started_at < ? AND seg.ended_at > ?",
            (_utc_iso(effective_end), _utc_iso(range_start)),
        ).fetchall()

        for segment in segments:
            session_id = segment["session_id"]
            recorded_session_durations[session_id] = int(segment["session_total_seconds"] or 0)
            if segment["status"] == "stopped":
                completed_sessions.add(session_id)

            segment_start = _utc_datetime(segment["started_at"])
            segment_end = _utc_datetime(segment["ended_at"])
            if segment["status"] == "stopped" and segment["stopped_at"]:
                segment_end = min(segment_end, _utc_datetime(segment["stopped_at"]))
            cursor = max(segment_start, range_start)
            clipped_end = min(segment_end, range_end, effective_end)
            while cursor < clipped_end:
                local_day = cursor.astimezone(reporting_zone).date()
                next_day = _day_start(local_day + timedelta(days=1), reporting_zone)
                part_end = min(clipped_end, next_day)
                if part_end > cursor:
                    intervals_by_day_session[local_day][session_id].append((cursor, part_end))
                cursor = part_end

        # A legacy row is unattributed if it has no segments at all; do not
        # infer elapsed duration from started_at/paused_at/stopped_at.
        legacy_count = db.execute(
            "SELECT COUNT(*) FROM study_sessions AS sess "
            "WHERE sess.started_at >= ? AND sess.started_at < ? AND sess.started_at <= ? "
            "AND NOT EXISTS (SELECT 1 FROM study_session_segments AS seg WHERE seg.session_id=sess.id)",
            (_utc_iso(range_start), _utc_iso(effective_end), _utc_iso(range_end)),
        ).fetchone()[0]

    totals_by_day = defaultdict(int)
    contributing_session_ids = set()
    for day, by_session in intervals_by_day_session.items():
        for session_id, intervals in by_session.items():
            # Merge overlaps defensively so duplicate/overlapping rows for a
            # session never result in counting the same wall-time twice.
            intervals.sort(key=lambda interval: interval[0])
            merged_start = merged_end = None
            day_duration = 0
            for segment_start, segment_end in intervals:
                if merged_start is None:
                    merged_start, merged_end = segment_start, segment_end
                elif segment_start <= merged_end:
                    merged_end = max(merged_end, segment_end)
                else:
                    day_duration += int((merged_end - merged_start).total_seconds())
                    merged_start, merged_end = segment_start, segment_end
            if merged_start is not None:
                day_duration += int((merged_end - merged_start).total_seconds())
            totals_by_day[day] += day_duration
            contributing_session_ids.add(session_id)

    daily_breakdown = []
    total_seconds = 0
    for day in _days(start_day, end_day):
        seconds = totals_by_day.get(day, 0)
        total_seconds += seconds
        daily_breakdown.append({"date": day.isoformat(), "total_seconds": seconds})

    completed_durations = [recorded_session_durations[sid] for sid in completed_sessions]
    completed_count = len(completed_sessions)
    return {
        "start_date": start_day.isoformat(),
        "end_date": end_day.isoformat(),
        "timezone": reporting_timezone,
        "total_seconds": total_seconds,
        "completed_session_count": completed_count,
        "contributing_session_count": len(contributing_session_ids),
        "longest_session_seconds": max(completed_durations, default=0),
        "average_session_seconds": int(sum(completed_durations) / completed_count) if completed_count else 0,
        "daily_average_seconds": int(total_seconds / len(daily_breakdown)) if daily_breakdown else 0,
        "daily_breakdown": daily_breakdown,
        "historical_data": {
            "unattributed_legacy_sessions_count": legacy_count,
            "limitation": (
                "Sessions without recorded segment rows are excluded from duration and session metrics; "
                "their exact study intervals and reporting-date allocation cannot be reconstructed."
            ),
        },
        "_session_durations": recorded_session_durations,
    }


def _days(start_day, end_day):
    current = start_day
    while current <= end_day:
        yield current
        current += timedelta(days=1)


def _public(data):
    result = dict(data)
    result.pop("_session_durations", None)
    return result


def daily(database_path, day, now=None, reporting_timezone=REPORTING_TIMEZONE):
    day = parse_date(day)
    data = _date_range_data(database_path, day, day, now or _now_utc(), reporting_timezone)
    return {
        "period": "day",
        **_public(data),
        "longest_individual_study_session_seconds": data["longest_session_seconds"],
        "average_session_duration_seconds": data["average_session_seconds"],
    }


def today(database_path, now=None, reporting_timezone=REPORTING_TIMEZONE):
    instant = (now or _now_utc()).astimezone(timezone.utc)
    try:
        zone = ZoneInfo(reporting_timezone)
    except (TypeError, ValueError, KeyError) as error:
        raise StatisticsError(f"Unknown reporting timezone: {reporting_timezone}") from error
    current_day = instant.astimezone(zone).date()
    return daily(database_path, current_day.isoformat(), instant, reporting_timezone)


def weekly(database_path, requested_day, now=None, reporting_timezone=REPORTING_TIMEZONE):
    requested_day = parse_date(requested_day)
    monday = requested_day - timedelta(days=requested_day.weekday())
    sunday = monday + timedelta(days=6)
    data = _date_range_data(database_path, monday, sunday, now or _now_utc(), reporting_timezone)
    return {
        "period": "week",
        "week_start_date": monday.isoformat(),
        "week_end_date": sunday.isoformat(),
        **_public(data),
        "best_study_day": _best_day(data["daily_breakdown"]),
    }


def monthly(database_path, year, month, now=None, reporting_timezone=REPORTING_TIMEZONE):
    if type(year) is not int or not 1 <= year <= 9999:
        raise StatisticsError("year must be an integer from 1 to 9999")
    if type(month) is not int or not 1 <= month <= 12:
        raise StatisticsError("month must be an integer from 1 to 12")
    start_day = date(year, month, 1)
    end_day = date(year, month, calendar.monthrange(year, month)[1])
    if end_day > date.max - timedelta(days=1):
        raise StatisticsError("month must allow calculation of the following date boundary")
    data = _date_range_data(database_path, start_day, end_day, now or _now_utc(), reporting_timezone)

    weekly_breakdown = []
    cursor = start_day
    while cursor <= end_day:
        week_start = cursor
        week_end = min(end_day, week_start + timedelta(days=6 - week_start.weekday()))
        week_total = sum(
            item["total_seconds"] for item in data["daily_breakdown"]
            if week_start <= date.fromisoformat(item["date"]) <= week_end
        )
        weekly_breakdown.append({
            "start_date": week_start.isoformat(),
            "end_date": week_end.isoformat(),
            "total_seconds": week_total,
        })
        cursor = week_end + timedelta(days=1)

    return {
        "period": "month",
        "year": year,
        "month": month,
        **_public(data),
        "best_study_day": _best_day(data["daily_breakdown"]),
        "weekly_breakdown": weekly_breakdown,
    }


def date_range(database_path, start_date, end_date, now=None, reporting_timezone=REPORTING_TIMEZONE):
    start_day = parse_date(start_date, "start_date")
    end_day = parse_date(end_date, "end_date")
    if start_day > end_day:
        raise StatisticsError("start_date must be on or before end_date")
    data = _date_range_data(database_path, start_day, end_day, now or _now_utc(), reporting_timezone)
    return {"period": "range", **_public(data), "best_study_day": _best_day(data["daily_breakdown"])}


def _best_day(daily_breakdown):
    if not daily_breakdown:
        return None
    best = max(daily_breakdown, key=lambda item: item["total_seconds"])
    return dict(best) if best["total_seconds"] > 0 else None