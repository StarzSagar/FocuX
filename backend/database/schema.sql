-- Focux V1 initial schema. Applied once through schema_migrations.
-- Historical version 1 schema: keep unchanged for migration tracking.
CREATE TABLE study_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'stopped')),
    started_at TEXT NOT NULL,
    paused_at TEXT,
    stopped_at TEXT,
    accumulated_seconds INTEGER NOT NULL DEFAULT 0 CHECK (accumulated_seconds >= 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK ((status = 'active' AND paused_at IS NULL AND stopped_at IS NULL)
        OR (status = 'paused' AND paused_at IS NOT NULL AND stopped_at IS NULL)
        OR (status = 'stopped' AND stopped_at IS NOT NULL))
);
CREATE UNIQUE INDEX ux_study_sessions_one_open ON study_sessions(status)
    WHERE status IN ('active', 'paused');
CREATE INDEX ix_study_sessions_history ON study_sessions(started_at DESC, id DESC);

CREATE TABLE daily_checklist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    checklist_date TEXT NOT NULL,
    title TEXT NOT NULL CHECK (length(trim(title)) > 0),
    is_completed INTEGER NOT NULL DEFAULT 0 CHECK (is_completed IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    display_order INTEGER NOT NULL DEFAULT 0 CHECK (display_order >= 0)
);
CREATE INDEX ix_daily_checklist_date_order ON daily_checklist(checklist_date, display_order, id);

-- Sync bookkeeping only. Checklist content has no sync relationship.
CREATE TABLE sync_metadata (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    last_successful_upload_at TEXT,
    last_successful_download_at TEXT,
    last_synced_date TEXT,
    last_sync_status TEXT,
    updated_at TEXT NOT NULL
);
INSERT INTO sync_metadata (id, updated_at)
VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));