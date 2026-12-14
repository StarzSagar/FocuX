"""Regression tests for SQLite session persistence, migrations, and locks."""

import sqlite3
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from backend.database.connection import database_connection, get_connection, initialize_database
from backend.database.sessions import get_open_session, pause_session, resume_session, start_session, stop_session


class DatabaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db = Path(self.temp.name) / "tracker.db"

    def tearDown(self):
        self.temp.cleanup()

    @staticmethod
    def at(seconds):
        dt = datetime(2026, 12, 5, 10, tzinfo=timezone.utc) + timedelta(seconds=seconds)
        return dt.isoformat(timespec="milliseconds").replace("+00:00", "Z")

    def insert_state(self, status):
        timestamp = self.at(0)
        with database_connection(self.db) as db:
            db.execute(
                "INSERT INTO study_sessions(status, started_at, paused_at, stopped_at, "
                "current_segment_started_at, accumulated_seconds, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, 0, ?, ?)",
                (status, timestamp, timestamp if status == "paused" else None,
                 timestamp if status == "stopped" else None,
                 timestamp if status == "active" else None, timestamp, timestamp),
            )

    def test_initialization_and_connections_close(self):
        initialize_database(self.db)
        initialize_database(self.db)
        with database_connection(self.db) as db:
            self.assertEqual([r[0] for r in db.execute("SELECT version FROM schema_migrations ORDER BY version")], [1, 2, 3, 4])
            self.assertEqual(db.execute("SELECT name FROM study_sessions").fetchall(), [])
            db.execute("CREATE TABLE cleanup_probe (value INTEGER)")
        with database_connection(self.db) as db:
            db.execute("INSERT INTO cleanup_probe VALUES (1)")
            self.assertEqual(db.execute("SELECT count(*) FROM cleanup_probe").fetchone()[0], 1)

    def test_v3_migration_preserves_sessions_and_segments_and_defaults_names(self):
        initialize_database(self.db)
        timestamp = self.at(0)
        with database_connection(self.db) as db:
            cursor = db.execute(
                "INSERT INTO study_sessions(status,started_at,stopped_at,accumulated_seconds,created_at,updated_at) "
                "VALUES('stopped',?,?,17,?,?)",
                (timestamp, self.at(17), timestamp, self.at(17)),
            )
            session_id = cursor.lastrowid
            db.execute(
                "INSERT INTO study_session_segments(session_id,started_at,ended_at,duration_seconds) "
                "VALUES(?,?,?,17)",
                (session_id, timestamp, self.at(17)),
            )
            db.execute("DELETE FROM schema_migrations WHERE version=4")
            db.execute("ALTER TABLE study_sessions DROP COLUMN name")

        initialize_database(self.db)
        with database_connection(self.db) as db:
            row = db.execute(
                "SELECT id,name,status,accumulated_seconds FROM study_sessions WHERE id=?",
                (session_id,),
            ).fetchone()
            segment = db.execute(
                "SELECT session_id,duration_seconds FROM study_session_segments WHERE session_id=?",
                (session_id,),
            ).fetchone()
            versions = [row[0] for row in db.execute("SELECT version FROM schema_migrations ORDER BY version")]
        self.assertEqual(tuple(row), (session_id, "Untitled session", "stopped", 17))
        self.assertEqual(tuple(segment), (session_id, 17))
        self.assertEqual(versions, [1, 2, 3, 4])

    def test_open_session_uniqueness(self):
        initialize_database(self.db)
        self.insert_state("active")
        with self.assertRaises(sqlite3.IntegrityError):
            self.insert_state("active")
        with database_connection(self.db) as db:
            db.execute("UPDATE study_sessions SET status='stopped', stopped_at=?", (self.at(1),))
        self.insert_state("paused")
        with self.assertRaises(sqlite3.IntegrityError):
            self.insert_state("paused")
        with database_connection(self.db) as db:
            db.execute("UPDATE study_sessions SET status='stopped', stopped_at=? WHERE status='paused'", (self.at(2),))
        self.insert_state("active")
        with self.assertRaises(sqlite3.IntegrityError):
            self.insert_state("paused")
        with database_connection(self.db) as db:
            db.execute("UPDATE study_sessions SET status='stopped', stopped_at=? WHERE status='active'", (self.at(3),))
        self.insert_state("stopped")
        self.insert_state("active")

    def test_pause_resume_recovery_active_stop_and_paused_stop(self):
        initialize_database(self.db)
        sid = start_session(self.db, self.at(0))
        pause_session(self.db, sid, self.at(10))
        resume_session(self.db, sid, self.at(20))
        pause_session(self.db, sid, self.at(25))
        resume_session(self.db, sid, self.at(30))
        pause_session(self.db, sid, self.at(37))
        self.assertEqual(get_open_session(self.db)["accumulated_seconds"], 22)
        resume_session(self.db, sid, self.at(40))
        # A fresh query connection models restart recovery.
        state = get_open_session(self.db)
        self.assertEqual((state["started_at"], state["current_segment_started_at"]), (self.at(0), self.at(40)))
        stop_session(self.db, sid, self.at(45))
        with database_connection(self.db) as db:
            self.assertEqual(tuple(db.execute("SELECT status, accumulated_seconds FROM study_sessions").fetchone()), ("stopped", 27))
        sid = start_session(self.db, self.at(100))
        pause_session(self.db, sid, self.at(109))
        stop_session(self.db, sid, self.at(190))
        with database_connection(self.db) as db:
            self.assertEqual(tuple(db.execute("SELECT status, accumulated_seconds FROM study_sessions WHERE id=?", (sid,)).fetchone()), ("stopped", 9))

    def test_v1_migration_preserves_data_and_runs_once(self):
        initialize_database(self.db)
        timestamp = self.at(0)
        # Emulate an actual v1 database: version 1 recorded, v2 not yet applied.
        with database_connection(self.db) as db:
            db.execute("INSERT INTO study_sessions(status,started_at,accumulated_seconds,created_at,updated_at) VALUES('active',?,42,?,?)", (timestamp, timestamp, timestamp))
            db.execute("DELETE FROM schema_migrations WHERE version=2")
            db.execute("DELETE FROM schema_migrations WHERE version=3")
            db.execute("DELETE FROM schema_migrations WHERE version=4")
            db.execute("DROP TABLE study_session_segments")
            db.execute("ALTER TABLE study_sessions DROP COLUMN current_segment_started_at")
            db.execute("ALTER TABLE study_sessions DROP COLUMN name")
            db.execute("DROP INDEX ux_study_sessions_one_open")
            db.execute("CREATE UNIQUE INDEX ux_study_sessions_one_open ON study_sessions(status) WHERE status IN ('active','paused')")
        initialize_database(self.db)
        initialize_database(self.db)
        with database_connection(self.db) as db:
            self.assertEqual(tuple(db.execute("SELECT accumulated_seconds,current_segment_started_at,name FROM study_sessions").fetchone()), (42, None, "Untitled session"))
            self.assertEqual(db.execute("SELECT count(*) FROM study_sessions").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT count(*) FROM schema_migrations").fetchone()[0], 4)
            sql = db.execute("SELECT sql FROM sqlite_master WHERE name='ux_study_sessions_one_open'").fetchone()[0]
            self.assertIn("ON study_sessions((1))", sql)


if __name__ == "__main__":
    unittest.main()