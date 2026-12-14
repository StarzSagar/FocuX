"""Statistics API coverage using isolated temporary SQLite databases."""

import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from backend.app import create_app
from backend.config import Config
from backend.database.connection import database_connection
from backend.services import statistics_service, timer_service


class StatisticsConfig(Config):
    TESTING = True
    DEBUG = False


class StatisticsApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        StatisticsConfig.DATABASE_PATH = Path(self.temp.name) / "statistics.db"
        self.app = create_app(StatisticsConfig)
        self.client = self.app.test_client()
        self.clock_patcher = patch.object(
            statistics_service, "_now_utc",
            return_value=datetime(2027, 2, 1, tzinfo=timezone.utc),
        )
        self.clock_patcher.start()

    def tearDown(self):
        self.clock_patcher.stop()
        self.temp.cleanup()

    def _session(self, start, end=None, segments=None, legacy=False):
        """Insert a stopped/active session and its real UTC interval rows."""
        start = start.astimezone(timezone.utc)
        end = end.astimezone(timezone.utc) if end else None
        fmt = lambda value: value.isoformat(timespec="milliseconds").replace("+00:00", "Z")
        with database_connection(StatisticsConfig.DATABASE_PATH) as db:
            timestamp = fmt(start)
            cursor = db.execute(
                "INSERT INTO study_sessions(status,started_at,stopped_at,accumulated_seconds,created_at,updated_at,current_segment_started_at) "
                "VALUES(?, ?, ?, 0, ?, ?, ?)",
                ("stopped" if end else "active", timestamp, fmt(end) if end else None, timestamp, fmt(end or start), None if legacy else (timestamp if not segments and not end else None)),
            )
            session_id = cursor.lastrowid
            if legacy:
                return session_id
            intervals = segments if segments is not None else ([(start, end)] if end else [])
            for segment_start, segment_end in intervals:
                if segment_end is not None and segment_end > segment_start:
                    db.execute(
                        "INSERT INTO study_session_segments(session_id,started_at,ended_at,duration_seconds) VALUES(?,?,?,?)",
                        (session_id, fmt(segment_start), fmt(segment_end), int((segment_end-segment_start).total_seconds())),
                    )
        return session_id

    def test_today_statistics_and_zero_for_empty_day(self):
        start = datetime(2026, 12, 4, 18, 30, tzinfo=timezone.utc)  # 00:00 IST Dec 5
        end = datetime(2026, 12, 4, 18, 40, tzinfo=timezone.utc)
        self._session(start, end)
        fixed_now = datetime(2026, 12, 5, 1, 0, tzinfo=timezone.utc)  # 06:30 IST
        with patch.object(statistics_service, "_now_utc", return_value=fixed_now):
            response = self.client.get("/api/statistics/today")
        self.assertEqual(response.status_code, 200)
        data = response.get_json()["statistics"]
        self.assertEqual((data["period"], data["start_date"], data["timezone"]), ("day", "2026-12-05", "Asia/Kolkata"))
        self.assertEqual((data["total_seconds"], data["completed_session_count"], data["longest_individual_study_session_seconds"]), (600, 1, 600))
        future_today = datetime(2026, 12, 7, 1, 0, tzinfo=timezone.utc)
        with patch.object(statistics_service, "_now_utc", return_value=future_today):
            today_response = self.client.get("/api/statistics/today").get_json()["statistics"]
        self.assertEqual((today_response["start_date"], today_response["total_seconds"]), ("2026-12-07", 0))
        empty = self.client.get("/api/statistics/day?date=2026-12-07").get_json()["statistics"]
        self.assertEqual((empty["total_seconds"], empty["completed_session_count"], empty["daily_breakdown"][0]["total_seconds"]), (0, 0, 0))

    def test_week_monday_sunday_multiple_days_and_week_boundary(self):
        # Study from Sunday 23:59 IST into Monday 00:01 IST (split by Monday).
        self._session(
            datetime(2026, 12, 6, 18, 29, tzinfo=timezone.utc),
            datetime(2026, 12, 6, 18, 31, tzinfo=timezone.utc),
        )
        # Another session on Friday within that same Monday-Sunday week.
        self._session(
            datetime(2026, 12, 4, 3, 0, tzinfo=timezone.utc),
            datetime(2026, 12, 4, 3, 5, tzinfo=timezone.utc),
        )
        response = self.client.get("/api/statistics/week?date=2026-12-06")
        self.assertEqual(response.status_code, 200)
        data = response.get_json()["statistics"]
        self.assertEqual((data["week_start_date"], data["week_end_date"]), ("2026-11-30", "2026-12-06"))
        self.assertEqual(len(data["daily_breakdown"]), 7)
        self.assertEqual(data["daily_breakdown"][4]["total_seconds"], 300)
        self.assertEqual(data["total_seconds"], 360)

    def test_month_daily_totals_and_weekly_boundaries(self):
        # December begins Tuesday; month weekly buckets are Monday-aligned,
        # clipped at month edges: Dec 1-6, Dec 7-13, etc.
        self._session(datetime(2026, 12, 1, 0, 0, tzinfo=timezone.utc), datetime(2026, 12, 1, 0, 10, tzinfo=timezone.utc))
        self._session(datetime(2026, 12, 31, 12, 55, tzinfo=timezone.utc), datetime(2026, 12, 31, 13, 5, tzinfo=timezone.utc))
        data = self.client.get("/api/statistics/month?year=2026&month=12").get_json()["statistics"]
        self.assertEqual((data["start_date"], data["end_date"], len(data["daily_breakdown"])), ("2026-12-01", "2026-12-31", 31))
        self.assertEqual(data["total_seconds"], 1200)
        self.assertEqual(data["daily_breakdown"][0]["total_seconds"], 600)
        self.assertEqual(data["daily_breakdown"][-1]["total_seconds"], 600)
        self.assertEqual(data["daily_average_seconds"], 1200 // 31)
        self.assertEqual(data["weekly_breakdown"][0], {"start_date": "2026-12-01", "end_date": "2026-12-06", "total_seconds": 600})
        self.assertEqual(data["weekly_breakdown"][-1]["end_date"], "2026-12-31")

    def test_month_endpoint_live_response_is_renderable_for_current_and_previous_month(self):
        for year, month, count in ((2027, 2, 28), (2027, 1, 31), (2024, 2, 29)):
            response = self.client.get(f"/api/statistics/month?year={year}&month={month}")
            self.assertEqual(response.status_code, 200)
            payload = response.get_json()
            self.assertTrue(payload["success"])
            data = payload["statistics"]
            self.assertEqual((data["year"], data["month"], len(data["daily_breakdown"])), (year, month, count))
            self.assertTrue(all(isinstance(day["total_seconds"], int) for day in data["daily_breakdown"]))

    def test_heatmap_range_has_zero_study_days_and_correct_kolkata_totals(self):
        self._session(
            datetime(2026, 12, 4, 18, 30, tzinfo=timezone.utc),
            datetime(2026, 12, 4, 19, 30, tzinfo=timezone.utc),
        )
        response = self.client.get("/api/statistics/range?start_date=2026-12-05&end_date=2026-12-07")
        self.assertEqual(response.status_code, 200)
        data = response.get_json()["statistics"]
        self.assertEqual(data["timezone"], "Asia/Kolkata")
        self.assertEqual(data["daily_breakdown"], [
            {"date": "2026-12-05", "total_seconds": 3600},
            {"date": "2026-12-06", "total_seconds": 0},
            {"date": "2026-12-07", "total_seconds": 0},
        ])

    def test_custom_range_cross_month_and_session_metric(self):
        # Full session runs from Dec 31 23:59 IST through Jan 1 00:02 IST,
        # split over calendar-year reporting days.
        self._session(datetime(2026, 12, 31, 18, 29, tzinfo=timezone.utc), datetime(2026, 12, 31, 18, 32, tzinfo=timezone.utc))
        data = self.client.get("/api/statistics/range?start_date=2026-12-31&end_date=2027-01-01").get_json()["statistics"]
        self.assertEqual(data["daily_breakdown"], [
            {"date": "2026-12-31", "total_seconds": 60},
            {"date": "2027-01-01", "total_seconds": 120},
        ])
        self.assertEqual((data["total_seconds"], data["completed_session_count"], data["longest_session_seconds"]), (180, 1, 180))


    def test_timezone_is_explicit_and_host_timezone_independent(self):
        instant = datetime(2026, 12, 5, 18, 30, tzinfo=timezone.utc)
        for zone in ("America/Los_Angeles", "Pacific/Auckland"):
            data = statistics_service.daily(
                StatisticsConfig.DATABASE_PATH,
                "2026-12-06",
                now=instant,
                reporting_timezone=zone,
            )
            self.assertEqual((data["timezone"], data["start_date"]), (zone, "2026-12-06"))

    def test_cross_midnight_segments_and_multiple_sessions_same_day(self):
        self._session(datetime(2026, 12, 5, 18, 29, tzinfo=timezone.utc), datetime(2026, 12, 5, 18, 32, tzinfo=timezone.utc))
        self._session(datetime(2026, 12, 5, 18, 35, tzinfo=timezone.utc), datetime(2026, 12, 5, 18, 45, tzinfo=timezone.utc))
        day5 = self.client.get("/api/statistics/day?date=2026-12-05").get_json()["statistics"]
        day6 = self.client.get("/api/statistics/day?date=2026-12-06").get_json()["statistics"]
        self.assertEqual((day5["total_seconds"], day5["completed_session_count"], day5["contributing_session_count"]), (60, 1, 1))
        self.assertEqual((day6["total_seconds"], day6["completed_session_count"], day6["longest_session_seconds"]), (720, 2, 600))

    def test_paused_time_excluded_from_all_stats(self):
        # One hour wall-clock, with a 50-minute pause between two 5-minute segments.
        self._session(
            datetime(2026, 12, 5, 0, 0, tzinfo=timezone.utc),
            datetime(2026, 12, 5, 1, 0, tzinfo=timezone.utc),
            segments=[
                (datetime(2026, 12, 5, 0, 0, tzinfo=timezone.utc), datetime(2026, 12, 5, 0, 5, tzinfo=timezone.utc)),
                (datetime(2026, 12, 5, 0, 55, tzinfo=timezone.utc), datetime(2026, 12, 5, 1, 0, tzinfo=timezone.utc)),
            ],
        )
        data = self.client.get("/api/statistics/day?date=2026-12-05").get_json()["statistics"]
        self.assertEqual(data["total_seconds"], 600)
        self.assertEqual((data["completed_session_count"], data["longest_session_seconds"]), (1, 600))

    def test_week_boundary_splits_session_and_counts_full_completed_duration(self):
        # Sun 23:59 IST through Monday 00:01 IST (two minutes in full).
        self._session(
            datetime(2026, 12, 6, 18, 29, tzinfo=timezone.utc),
            datetime(2026, 12, 6, 18, 31, tzinfo=timezone.utc),
        )
        sunday = self.client.get("/api/statistics/week?date=2026-12-06").get_json()["statistics"]
        monday = self.client.get("/api/statistics/week?date=2026-12-07").get_json()["statistics"]
        self.assertEqual((sunday["total_seconds"], sunday["longest_session_seconds"]), (60, 120))
        self.assertEqual((monday["total_seconds"], monday["longest_session_seconds"]), (60, 120))
        self.assertEqual((sunday["average_session_seconds"], monday["average_session_seconds"]), (120, 120))

    def test_no_double_count_for_overlapping_recorded_rows(self):
        session_id = self._session(
            datetime(2026, 12, 5, 0, 0, tzinfo=timezone.utc),
            datetime(2026, 12, 5, 0, 10, tzinfo=timezone.utc),
        )
        # Duplicate overlaps after the persisted stop are ignored; valid
        # measured time ends at stopped_at.
        with database_connection(StatisticsConfig.DATABASE_PATH) as db:
            db.execute(
                "INSERT INTO study_session_segments(session_id,started_at,ended_at,duration_seconds) VALUES(?,?,?,?)",
                (session_id, "2026-12-05T00:05:00Z", "2026-12-05T00:15:00Z", 600),
            )
        stats = self.client.get("/api/statistics/day?date=2026-12-05").get_json()["statistics"]
        self.assertEqual(stats["total_seconds"], 600)

    def test_session_rename_preserves_stats_and_delete_recalculates_all_periods(self):
        start = datetime(2026, 12, 5, 4, 0, tzinfo=timezone.utc)
        stop = datetime(2026, 12, 5, 5, 0, tzinfo=timezone.utc)
        with patch.object(timer_service, "_get_now", return_value=start):
            started = self.client.post("/api/timer/start").get_json()["session"]
        with patch.object(timer_service, "_get_now", return_value=stop):
            self.client.post("/api/timer/stop")
        session_id = started["id"]

        endpoints = (
            "/api/statistics/day?date=2026-12-05",
            "/api/statistics/week?date=2026-12-05",
            "/api/statistics/month?year=2026&month=12",
            "/api/statistics/range?start_date=2026-12-01&end_date=2026-12-31",
        )
        totals_before = [
            self.client.get(endpoint).get_json()["statistics"]["total_seconds"]
            for endpoint in endpoints
        ]
        self.assertEqual(totals_before, [3600, 3600, 3600, 3600])

        renamed = self.client.patch(
            f"/api/timer/sessions/{session_id}",
            json={"name": "Mathematics - Calculus"},
        )
        self.assertEqual(renamed.status_code, 200)
        totals_after_rename = [
            self.client.get(endpoint).get_json()["statistics"]["total_seconds"]
            for endpoint in endpoints
        ]
        self.assertEqual(totals_after_rename, totals_before)

        with database_connection(StatisticsConfig.DATABASE_PATH) as db:
            self.assertEqual(db.execute(
                "SELECT count(*) FROM study_session_segments WHERE session_id=?",
                (session_id,),
            ).fetchone()[0], 1)
        self.assertEqual(self.client.delete(f"/api/timer/sessions/{session_id}").status_code, 200)

        totals_after_delete = [
            self.client.get(endpoint).get_json()["statistics"]["total_seconds"]
            for endpoint in endpoints
        ]
        self.assertEqual(totals_after_delete, [0, 0, 0, 0])
        heatmap_data = self.client.get(endpoints[3]).get_json()["statistics"]["daily_breakdown"]
        self.assertEqual(len(heatmap_data), 31)
        self.assertTrue(all(day["total_seconds"] == 0 for day in heatmap_data))
        with database_connection(StatisticsConfig.DATABASE_PATH) as db:
            self.assertEqual(db.execute(
                "SELECT count(*) FROM study_session_segments WHERE session_id=?",
                (session_id,),
            ).fetchone()[0], 0)

    def test_future_date_and_legacy_unattributed_limitation(self):
        self._session(datetime(2026, 12, 5, 0, 0, tzinfo=timezone.utc), legacy=True)
        data = self.client.get("/api/statistics/day?date=2026-12-05").get_json()["statistics"]
        self.assertEqual(data["total_seconds"], 0)
        self.assertEqual(data["historical_data"]["unattributed_legacy_sessions_count"], 1)
        later = self.client.get("/api/statistics/day?date=2026-12-20").get_json()["statistics"]
        self.assertEqual(later["historical_data"]["unattributed_legacy_sessions_count"], 0)
        with patch.object(statistics_service, "_now_utc", return_value=datetime(2026, 12, 5, 0, 0, tzinfo=timezone.utc)):
            future = self.client.get("/api/statistics/day?date=2026-12-06").get_json()["statistics"]
        self.assertEqual((future["total_seconds"], future["daily_breakdown"][0]["total_seconds"]), (0, 0))

    def test_invalid_date_month_range_and_api_shapes(self):
        for endpoint in (
            "/api/statistics/day?date=2026-02-30",
            "/api/statistics/week?date=2026-2-1",
            "/api/statistics/range?start_date=2026-12-02&end_date=2026-12-01",
            "/api/statistics/range?start_date=2026-02-30&end_date=2026-03-01",
            "/api/statistics/month?year=2026&month=13",
            "/api/statistics/month?year=0&month=1",
            "/api/statistics/month?year=9999&month=12",
            "/api/statistics/month?year=2026",
            "/api/statistics/month?year=nope&month=1",
        ):
            response = self.client.get(endpoint)
            self.assertEqual(response.status_code, 400, endpoint)
            self.assertFalse(response.get_json()["success"])
        for endpoint in ("/api/statistics/day?date=2026-12-05", "/api/statistics/week?date=2026-12-05", "/api/statistics/month?year=2026&month=12", "/api/statistics/range?start_date=2026-12-01&end_date=2026-12-02"):
            self.assertTrue(self.client.get(endpoint).get_json()["success"])

    def test_client_config_exposes_only_the_debug_ui_flag(self):
        response = self.client.get("/api/client-config")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), {"success": True, "development": False})

        class DevelopmentConfig(StatisticsConfig):
            DEBUG = True

        dev_app = create_app(DevelopmentConfig)
        dev_payload = dev_app.test_client().get("/api/client-config").get_json()
        self.assertEqual(dev_payload, {"success": True, "development": True})


if __name__ == "__main__":
    unittest.main()