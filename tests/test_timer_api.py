"""Deterministic service and HTTP tests for stopwatch functionality."""

import tempfile
import unittest
import os
import time
from datetime import datetime, timezone
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from backend.app import create_app
from backend.config import Config
from backend.database.connection import database_connection
from backend.services import timer_service


class TestConfig(Config):
    TESTING = True


class TimerApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        TestConfig.DATABASE_PATH = Path(self.temp.name) / "test.db"
        self.app = create_app(TestConfig)
        self.client = self.app.test_client()

    def tearDown(self):
        self.temp.cleanup()

    @staticmethod
    def instant(seconds):
        return datetime(2026, 12, 6, 0, 0, tzinfo=timezone.utc).replace(microsecond=0) + __import__("datetime").timedelta(seconds=seconds)

    def clock(self, seconds):
        with patch.object(timer_service, "_get_now", return_value=self.instant(seconds)):
            return self.client

    def test_api_start_pause_resume_stop_and_invalid_transitions(self):
        self.assertEqual(self.client.post("/api/timer/pause").status_code, 409)
        with patch.object(timer_service, "_get_now", return_value=self.instant(0)):
            started = self.client.post("/api/timer/start")
            self.assertEqual(started.status_code, 201)
            payload = started.get_json()
            self.assertTrue(payload["success"])
            sid = payload["session"]["id"]
            self.assertEqual(payload["session"]["current_segment_started_at"], payload["session"]["started_at"])
            self.assertEqual(self.client.post("/api/timer/start").status_code, 409)
        with patch.object(timer_service, "_get_now", return_value=self.instant(10)):
            paused = self.client.post("/api/timer/pause")
            self.assertEqual(paused.status_code, 200)
            self.assertEqual(paused.get_json()["session"]["accumulated_seconds"], 10)
            self.assertIsNone(paused.get_json()["session"]["current_segment_started_at"])
        status = self.client.get("/api/timer/status").get_json()["timer"]
        self.assertEqual((status["status"], status["current_focus_seconds"]), ("paused", 10))
        with patch.object(timer_service, "_get_now", return_value=self.instant(20)):
            resumed = self.client.post("/api/timer/resume")
            self.assertEqual(resumed.status_code, 200)
        with patch.object(timer_service, "_get_now", return_value=self.instant(30)):
            stopped = self.client.post("/api/timer/stop")
            self.assertEqual(stopped.status_code, 200)
            self.assertEqual(stopped.get_json()["session"]["accumulated_seconds"], 20)
        self.assertEqual(self.client.post("/api/timer/resume").status_code, 409)
        history = self.client.get("/api/timer/history").get_json()
        self.assertTrue(history["success"])
        self.assertEqual(history["sessions"][0]["id"], sid)

    def test_status_daily_cross_midnight_and_idle(self):
        with patch.object(timer_service, "_get_now", return_value=self.instant(0)):
            self.client.post("/api/timer/start")
        # Current time 00:00:30Z: session began at 00:00:00Z.
        fixed_now = datetime(2026, 12, 6, 0, 0, 30, tzinfo=timezone.utc)
        with self.app.app_context():
            result = timer_service.status(TestConfig.DATABASE_PATH, now=fixed_now)
        self.assertEqual(result["current_focus_seconds"], 30)
        self.assertEqual(result["total_daily_study_seconds"], 30)
        # Stop original segment at midnight; next session adds only to next day.
        midnight = datetime(2026, 12, 6, 0, 0, tzinfo=timezone.utc)
        # Stop original segment at midnight, then start a separate next-day session.
        with patch.object(timer_service, "_get_now", return_value=midnight):
            self.client.post("/api/timer/stop")
        with patch.object(timer_service, "_get_now", return_value=midnight):
            self.client.post("/api/timer/start")
        with self.app.app_context():
            with patch.object(timer_service, "_get_now", return_value=datetime(2026, 12, 6, 0, 0, 30, tzinfo=timezone.utc)):
                timer_service.pause(TestConfig.DATABASE_PATH)
            result = timer_service.status(TestConfig.DATABASE_PATH, now=datetime(2026, 12, 6, 0, 0, 30, tzinfo=timezone.utc))
        self.assertEqual(result["total_daily_study_seconds"], 30)
        self.assertEqual(result["current_focus_seconds"], 30)
        with patch.object(timer_service, "_get_now", return_value=datetime(2026, 12, 6, 0, 1, tzinfo=timezone.utc)):
            self.client.post("/api/timer/stop")
        idle = self.client.get("/api/timer/status").get_json()["timer"]
        self.assertEqual(idle["status"], "idle")
        self.assertIsNone(idle["session_id"])

    def test_legacy_active_session_fails_recoverably(self):
        with database_connection(TestConfig.DATABASE_PATH) as db:
            db.execute(
                "INSERT INTO study_sessions(status,started_at,accumulated_seconds,created_at,updated_at) "
                "VALUES('active','2026-12-05T00:00:00Z',17,'2026-12-05T00:00:00Z','2026-12-05T00:00:00Z')"
            )
        response = self.client.post("/api/timer/pause")
        self.assertEqual(response.status_code, 409)
        self.assertIn("no running-segment timestamp", response.get_json()["error"])
        with database_connection(TestConfig.DATABASE_PATH) as db:
            row = db.execute("SELECT status, accumulated_seconds, current_segment_started_at FROM study_sessions").fetchone()
            self.assertEqual(tuple(row), ("active", 17, None))

    def test_paused_restart_recovery_and_bad_history_query(self):
        with patch.object(timer_service, "_get_now", return_value=self.instant(0)):
            self.client.post("/api/timer/start")
        with patch.object(timer_service, "_get_now", return_value=self.instant(5)):
            self.client.post("/api/timer/pause")
        # Status reads persisted paused row via a separate request/connection.
        state = self.client.get("/api/timer/status").get_json()["timer"]
        self.assertEqual((state["status"], state["accumulated_seconds"], state["current_focus_seconds"]), ("paused", 5, 5))
        self.assertEqual(self.client.get("/api/timer/history?limit=9999").status_code, 400)

    def test_sessions_for_date_split_completed_session_at_reporting_midnight(self):
        start = datetime(2026, 11, 14, 18, 0, tzinfo=timezone.utc)
        stop = datetime(2026, 11, 14, 20, 0, tzinfo=timezone.utc)
        with patch.object(timer_service, "_get_now", return_value=start):
            started = self.client.post("/api/timer/start").get_json()["session"]
        with patch.object(timer_service, "_get_now", return_value=stop):
            self.client.post("/api/timer/stop")

        first_day = self.client.get("/api/timer/sessions?date=2026-11-14").get_json()["sessions"]
        second_day = self.client.get("/api/timer/sessions?date=2026-11-15").get_json()["sessions"]
        self.assertEqual(len(first_day), 1)
        self.assertEqual(len(second_day), 1)
        self.assertEqual((first_day[0]["id"], second_day[0]["id"]), (started["id"], started["id"]))
        self.assertEqual((first_day[0]["contribution_seconds"], second_day[0]["contribution_seconds"]), (1800, 5400))
        self.assertEqual((first_day[0]["full_session_seconds"], second_day[0]["full_session_seconds"]), (7200, 7200))
        self.assertEqual(first_day[0]["name"], "Untitled session")
        self.assertEqual(first_day[0]["status"], "stopped")
        with database_connection(TestConfig.DATABASE_PATH) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM study_sessions").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT count(*) FROM study_session_segments").fetchone()[0], 1)

    def test_sessions_for_date_include_live_active_segment_clipped_per_day(self):
        start = datetime(2026, 11, 14, 18, 0, tzinfo=timezone.utc)
        now = datetime(2026, 11, 14, 19, 0, tzinfo=timezone.utc)
        with patch.object(timer_service, "_get_now", return_value=start):
            started = self.client.post("/api/timer/start").get_json()["session"]
        with patch.object(timer_service, "_get_now", return_value=now):
            first_day = self.client.get("/api/timer/sessions?date=2026-11-14").get_json()["sessions"]
            second_day = self.client.get("/api/timer/sessions?date=2026-11-15").get_json()["sessions"]

        self.assertEqual((first_day[0]["id"], second_day[0]["id"]), (started["id"], started["id"]))
        self.assertEqual((first_day[0]["contribution_seconds"], second_day[0]["contribution_seconds"]), (1800, 1800))
        self.assertEqual((first_day[0]["full_session_seconds"], second_day[0]["full_session_seconds"]), (3600, 3600))
        self.assertEqual((first_day[0]["status"], second_day[0]["status"]), ("active", "active"))
        with database_connection(TestConfig.DATABASE_PATH) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM study_session_segments").fetchone()[0], 0)

    def test_paused_session_listing_excludes_paused_time(self):
        start = datetime(2026, 12, 5, 10, 0, tzinfo=timezone.utc)
        paused_at = datetime(2026, 12, 5, 10, 0, 10, tzinfo=timezone.utc)
        listed_at = datetime(2026, 12, 5, 11, 0, tzinfo=timezone.utc)
        with patch.object(timer_service, "_get_now", return_value=start):
            self.client.post("/api/timer/start")
        with patch.object(timer_service, "_get_now", return_value=paused_at):
            self.client.post("/api/timer/pause")
        with patch.object(timer_service, "_get_now", return_value=listed_at):
            sessions = self.client.get("/api/timer/sessions?date=2026-12-05").get_json()["sessions"]
        self.assertEqual(len(sessions), 1)
        self.assertEqual((sessions[0]["status"], sessions[0]["contribution_seconds"], sessions[0]["full_session_seconds"]), ("paused", 10, 10))

    def test_session_rename_validation_preserves_session_and_segment_data(self):
        start = datetime(2026, 12, 5, 10, 0, tzinfo=timezone.utc)
        stop = datetime(2026, 12, 5, 10, 0, 10, tzinfo=timezone.utc)
        with patch.object(timer_service, "_get_now", return_value=start):
            session_id = self.client.post("/api/timer/start").get_json()["session"]["id"]
        with patch.object(timer_service, "_get_now", return_value=stop):
            self.client.post("/api/timer/stop")
        with database_connection(TestConfig.DATABASE_PATH) as db:
            before = tuple(db.execute(
                "SELECT started_at,stopped_at,created_at,updated_at,accumulated_seconds "
                "FROM study_sessions WHERE id=?",
                (session_id,),
            ).fetchone())
            segments_before = [tuple(row) for row in db.execute(
                "SELECT started_at,ended_at,duration_seconds FROM study_session_segments WHERE session_id=?",
                (session_id,),
            )]

        renamed = self.client.patch(f"/api/timer/sessions/{session_id}", json={"name": "  Mathematics - Calculus  "})
        self.assertEqual(renamed.status_code, 200)
        self.assertEqual(renamed.get_json()["session"]["name"], "Mathematics - Calculus")
        for invalid_name in ("", "   \t\n"):
            self.assertEqual(self.client.patch(f"/api/timer/sessions/{session_id}", json={"name": invalid_name}).status_code, 400)
        self.assertEqual(self.client.patch(f"/api/timer/sessions/{session_id}", json={"other": "name"}).status_code, 400)
        with database_connection(TestConfig.DATABASE_PATH) as db:
            after = tuple(db.execute(
                "SELECT started_at,stopped_at,created_at,updated_at,accumulated_seconds "
                "FROM study_sessions WHERE id=?",
                (session_id,),
            ).fetchone())
            segments_after = [tuple(row) for row in db.execute(
                "SELECT started_at,ended_at,duration_seconds FROM study_session_segments WHERE session_id=?",
                (session_id,),
            )]
        self.assertEqual(after, before)
        self.assertEqual(segments_after, segments_before)

    def test_session_missing_and_delete_rules_and_segment_cascade(self):
        self.assertEqual(self.client.patch("/api/timer/sessions/999", json={"name": "Missing"}).status_code, 404)
        self.assertEqual(self.client.delete("/api/timer/sessions/999").status_code, 404)

        with patch.object(timer_service, "_get_now", return_value=self.instant(0)):
            active_id = self.client.post("/api/timer/start").get_json()["session"]["id"]
        self.assertEqual(self.client.delete(f"/api/timer/sessions/{active_id}").status_code, 409)
        with patch.object(timer_service, "_get_now", return_value=self.instant(10)):
            self.client.post("/api/timer/pause")
        self.assertEqual(self.client.delete(f"/api/timer/sessions/{active_id}").status_code, 409)
        with patch.object(timer_service, "_get_now", return_value=self.instant(20)):
            self.client.post("/api/timer/stop")
        with database_connection(TestConfig.DATABASE_PATH) as db:
            self.assertEqual(db.execute(
                "SELECT count(*) FROM study_session_segments WHERE session_id=?",
                (active_id,),
            ).fetchone()[0], 1)

        deleted = self.client.delete(f"/api/timer/sessions/{active_id}")
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(deleted.get_json()["deleted_id"], active_id)
        with database_connection(TestConfig.DATABASE_PATH) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM study_sessions WHERE id=?", (active_id,)).fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT count(*) FROM study_session_segments WHERE session_id=?", (active_id,)).fetchone()[0], 0)

    def test_legacy_sessions_are_listed_as_unattributed(self):
        timestamp = "2026-11-14T18:30:00.000Z"
        with database_connection(TestConfig.DATABASE_PATH) as db:
            cursor = db.execute(
                "INSERT INTO study_sessions(status,started_at,stopped_at,accumulated_seconds,created_at,updated_at) "
                "VALUES('stopped',?,? ,3600,?,?)",
                (timestamp, "2026-11-14T19:30:00.000Z", timestamp, "2026-11-14T19:30:00.000Z"),
            )
            session_id = cursor.lastrowid
        sessions = self.client.get("/api/timer/sessions?date=2026-11-15").get_json()["sessions"]
        self.assertEqual(len(sessions), 1)
        self.assertEqual(sessions[0]["id"], session_id)
        self.assertTrue(sessions[0]["legacy_unattributed"])
        self.assertIsNone(sessions[0]["contribution_seconds"])
        self.assertIsNone(sessions[0]["full_session_seconds"])

    def test_sessions_endpoint_rejects_missing_or_invalid_reporting_date(self):
        for path in (
            "/api/timer/sessions",
            "/api/timer/sessions?date=2026-02-30",
            "/api/timer/sessions?date=2026-2-3",
            "/api/timer/sessions?date=9999-12-31",
        ):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 400, path)

    def test_active_and_paused_sessions_recover_after_app_recreation(self):
        with patch.object(timer_service, "_get_now", return_value=self.instant(0)):
            started = self.client.post("/api/timer/start").get_json()["session"]
        # A newly-created Flask app represents a restarted server, sharing only SQLite.
        restarted_app = create_app(TestConfig)
        restarted = restarted_app.test_client()
        active = restarted.get("/api/timer/status").get_json()["timer"]
        self.assertEqual((active["status"], active["session_id"]), ("active", started["id"]))
        with patch.object(timer_service, "_get_now", return_value=self.instant(10)):
            self.assertEqual(restarted.post("/api/timer/pause").status_code, 200)
        restarted_app = create_app(TestConfig)
        paused = restarted_app.test_client().get("/api/timer/status").get_json()["timer"]
        self.assertEqual((paused["status"], paused["session_id"], paused["current_focus_seconds"]), ("paused", started["id"], 10))

    def test_concurrent_start_pause_and_separate_clients(self):
        clients = [self.app.test_client() for _ in range(8)]
        with ThreadPoolExecutor(max_workers=len(clients)) as executor:
            responses = list(executor.map(lambda client: client.post("/api/timer/start"), clients))
        self.assertEqual(sum(response.status_code == 201 for response in responses), 1)
        self.assertEqual(sum(response.status_code == 409 for response in responses), len(clients) - 1)

        pause_clients = [self.app.test_client() for _ in range(8)]
        with ThreadPoolExecutor(max_workers=len(pause_clients)) as executor:
            responses = list(executor.map(lambda client: client.post("/api/timer/pause"), pause_clients))
        self.assertEqual(sum(response.status_code == 200 for response in responses), 1)
        self.assertEqual(sum(response.status_code == 409 for response in responses), len(pause_clients) - 1)
        states = [client.get("/api/timer/status").get_json()["timer"] for client in clients]
        self.assertEqual({(state["status"], state["session_id"]) for state in states}, {("paused", 1)})

    def test_configured_timezone_and_multiple_readers_share_state(self):
        self.assertEqual(TestConfig.REPORTING_TIMEZONE, "Asia/Kolkata")
        with patch.object(timer_service, "_get_now", return_value=self.instant(0)):
            self.client.post("/api/timer/start")
        readers = [self.app.test_client() for _ in range(6)]
        with ThreadPoolExecutor(max_workers=len(readers)) as executor:
            results = list(executor.map(lambda client: client.get("/api/timer/status").get_json()["timer"], readers))
        self.assertEqual({(result["status"], result["session_id"]) for result in results}, {("active", 1)})

    def test_daily_boundaries_are_explicit_asia_kolkata_independent_of_host_tz(self):
        # 18:29:00 UTC is 23:59 IST; pause at 18:30:30 UTC crosses IST midnight.
        start = datetime(2026, 12, 5, 18, 29, tzinfo=timezone.utc)
        pause = datetime(2026, 12, 5, 18, 30, 30, tzinfo=timezone.utc)
        with patch.object(timer_service, "_get_now", return_value=start):
            self.client.post("/api/timer/start")
        with patch.object(timer_service, "_get_now", return_value=pause):
            self.client.post("/api/timer/pause")

        original_tz = os.environ.get("TZ")
        try:
            for host_tz in ("UTC0", "PST8PDT", "JST-9"):
                os.environ["TZ"] = host_tz
                if hasattr(time, "tzset"):
                    time.tzset()
                previous_day = timer_service.status(
                    TestConfig.DATABASE_PATH,
                    now=pause,
                    reporting_timezone=TestConfig.REPORTING_TIMEZONE,
                )
                # At 00:00:30 IST, only the 30 seconds after midnight belong
                # to today's local-calendar total.
                self.assertEqual(previous_day["total_daily_study_seconds"], 30)
                self.assertEqual(previous_day["status"], "paused")
        finally:
            if original_tz is None:
                os.environ.pop("TZ", None)
            else:
                os.environ["TZ"] = original_tz
            if hasattr(time, "tzset"):
                time.tzset()

        resume_time = datetime(2026, 12, 5, 18, 31, tzinfo=timezone.utc)
        with patch.object(timer_service, "_get_now", return_value=resume_time):
            self.client.post("/api/timer/resume")
        next_day = datetime(2026, 12, 5, 18, 31, 30, tzinfo=timezone.utc)
        with patch.object(timer_service, "_get_now", return_value=next_day):
            self.client.post("/api/timer/pause")
        next_status = timer_service.status(
            TestConfig.DATABASE_PATH,
            now=next_day,
            reporting_timezone=TestConfig.REPORTING_TIMEZONE,
        )
        # 30 seconds from the first segment after local midnight, plus the
        # resumed 30-second segment on that same Asia/Kolkata date.
        self.assertEqual(next_status["total_daily_study_seconds"], 60)


if __name__ == "__main__":
    unittest.main()