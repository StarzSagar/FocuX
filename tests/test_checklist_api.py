"""Temporary-database coverage for the daily checklist API and service."""

import tempfile
import unittest
from pathlib import Path

from backend.app import create_app
from backend.config import Config
from backend.database.connection import database_connection


class ChecklistConfig(Config):
    TESTING = True


class ChecklistApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        ChecklistConfig.DATABASE_PATH = Path(self.temp.name) / "checklist.db"
        self.app = create_app(ChecklistConfig)
        self.client = self.app.test_client()

    def tearDown(self):
        self.temp.cleanup()

    def create(self, date="2026-12-05", title="Read"):
        response = self.client.post("/api/checklist", json={"date": date, "title": title})
        self.assertEqual(response.status_code, 201, response.get_json())
        return response.get_json()["task"]

    def test_create_list_update_check_uncheck_edit_delete_and_reconnect(self):
        first = self.create(title=" Read chapter ")
        second = self.create(title="Write notes")
        self.assertEqual(first["title"], "Read chapter")
        self.assertEqual((first["display_order"], second["display_order"]), (0, 1))
        response = self.client.get("/api/checklist?date=2026-12-05")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([task["id"] for task in response.get_json()["tasks"]], [first["id"], second["id"]])

        checked = self.client.patch(f"/api/checklist/{first['id']}", json={"is_completed": True})
        self.assertTrue(checked.get_json()["task"]["is_completed"])
        unchecked = self.client.patch(f"/api/checklist/{first['id']}", json={"is_completed": False})
        self.assertFalse(unchecked.get_json()["task"]["is_completed"])
        edited = self.client.patch(f"/api/checklist/{first['id']}", json={"title": "Read two chapters"})
        self.assertEqual(edited.get_json()["task"]["title"], "Read two chapters")

        # A separate database connection sees committed state.
        with database_connection(ChecklistConfig.DATABASE_PATH) as db:
            self.assertEqual(db.execute("SELECT title FROM daily_checklist WHERE id=?", (first["id"],)).fetchone()[0], "Read two chapters")
        deleted = self.client.delete(f"/api/checklist/{second['id']}")
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.client.get("/api/checklist?date=2026-12-05").get_json()["tasks"], [edited.get_json()["task"]])

    def test_reorder_and_date_isolation(self):
        one = self.create(title="One")
        two = self.create(title="Two")
        other_date = self.create(date="2026-12-06", title="Other day")
        response = self.client.patch("/api/checklist/reorder", json={"date": "2026-12-05", "task_ids": [two["id"], one["id"]]})
        self.assertEqual(response.status_code, 200, response.get_json())
        self.assertEqual([task["id"] for task in response.get_json()["tasks"]], [two["id"], one["id"]])
        self.assertEqual([task["id"] for task in self.client.get("/api/checklist?date=2026-12-05").get_json()["tasks"]], [two["id"], one["id"]])
        self.assertEqual([task["id"] for task in self.client.get("/api/checklist?date=2026-12-06").get_json()["tasks"]], [other_date["id"]])
        invalid = self.client.patch("/api/checklist/reorder", json={"date": "2026-12-05", "task_ids": [one["id"]]})
        self.assertEqual(invalid.status_code, 400)

    def test_validation_and_not_found(self):
        for title in ("", "  \t\n "):
            response = self.client.post("/api/checklist", json={"date": "2026-12-05", "title": title})
            self.assertEqual(response.status_code, 400)
        for bad_date in ("2026-02-30", "12/05/2026", "2026-2-5"):
            response = self.client.get("/api/checklist", query_string={"date": bad_date})
            self.assertEqual(response.status_code, 400)
        self.assertEqual(self.client.get("/api/checklist").status_code, 400)
        self.assertEqual(self.client.patch("/api/checklist/9999", json={"title": "x"}).status_code, 404)
        self.assertEqual(self.client.delete("/api/checklist/9999").status_code, 404)

    def test_checklist_does_not_change_study_sessions(self):
        with database_connection(ChecklistConfig.DATABASE_PATH) as db:
            db.execute(
                "INSERT INTO study_sessions(status, started_at, current_segment_started_at, accumulated_seconds, created_at, updated_at) "
                "VALUES('active', '2026-12-05T10:00:00Z', '2026-12-05T10:00:00Z', 12, '2026-12-05T10:00:00Z', '2026-12-05T10:00:00Z')"
            )
            before = tuple(db.execute("SELECT id, status, accumulated_seconds, current_segment_started_at FROM study_sessions").fetchone())

        task = self.create()
        self.client.patch(f"/api/checklist/{task['id']}", json={"is_completed": True, "title": "Updated"})
        self.client.patch("/api/checklist/reorder", json={"date": "2026-12-05", "task_ids": [task["id"]]})
        self.client.delete(f"/api/checklist/{task['id']}")
        with database_connection(ChecklistConfig.DATABASE_PATH) as db:
            after = tuple(db.execute("SELECT id, status, accumulated_seconds, current_segment_started_at FROM study_sessions").fetchone())
        self.assertEqual(after, before)


if __name__ == "__main__":
    unittest.main()