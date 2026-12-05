-- 007_practice: the record of the Practice tab, and the mark that a scan was replayed over a day.
-- Apply: docker compose exec -T postgres psql -U scanner -d scanner < db/migrations/007_practice.sql
CREATE TABLE IF NOT EXISTS practice_sessions (
  id        TEXT PRIMARY KEY,                    -- the browser's session id
  day       DATE NOT NULL,                       -- the stored session that was practised
  ended_at  TIMESTAMPTZ NOT NULL,                -- when the practice session was finished (wall clock)
  body      JSONB NOT NULL,                      -- {id, day, startedAt, endedAt, endM, settings, trades: [...]} as the page's engine wrote it
  saved_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS practice_sessions_ended ON practice_sessions (ended_at DESC);
-- A scan that never fired on a day leaves no replay rows: without this mark the day read "preparing" for good
-- and every view replayed that scan again.
CREATE TABLE IF NOT EXISTS replay_done (
  day        DATE NOT NULL,
  scan       TEXT NOT NULL,
  scan_hash  TEXT NOT NULL,                      -- the hash the scan was replayed under (api/alerts.scan_files)
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (day, scan)
);
