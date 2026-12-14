-- V4: add a display name to existing study-session records.
ALTER TABLE study_sessions
    ADD COLUMN name TEXT NOT NULL DEFAULT 'Untitled session'
    CHECK (length(trim(name)) > 0);
