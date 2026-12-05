-- V2: retain running-segment start and enforce one open session total.
ALTER TABLE study_sessions ADD COLUMN current_segment_started_at TEXT;

-- Existing active rows deliberately retain NULL: migration cannot infer the
-- missing segment start, and must not invent time or reset accumulated seconds.
UPDATE study_sessions SET status='stopped', stopped_at=COALESCE(stopped_at, updated_at)
WHERE status='paused' AND stopped_at IS NULL;
DROP INDEX IF EXISTS ux_study_sessions_one_open;
CREATE UNIQUE INDEX ux_study_sessions_one_open
    ON study_sessions((1))
    WHERE status IN ('active', 'paused');