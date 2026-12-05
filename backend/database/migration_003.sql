-- V3: preserve session running segment boundaries for accurate daily totals.
CREATE TABLE study_session_segments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES study_sessions(id) ON DELETE CASCADE,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    duration_seconds INTEGER NOT NULL CHECK (duration_seconds >= 0)
);
CREATE INDEX ix_study_session_segments_session ON study_session_segments(session_id, started_at);
CREATE INDEX ix_study_session_segments_period ON study_session_segments(started_at, ended_at);