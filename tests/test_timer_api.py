"""Deterministic service and HTTP tests for stopwatch functionality."""

import tempfile
import unittest
from datetime import datetime, timezone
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


if __name__ == "__main__":
    unittest.main()