-- 008_watchlist: the saved list of the Watchlist page (web/watchlist.html), one list shared by every browser.
-- Apply: docker compose exec -T postgres psql -U scanner -d scanner < db/migrations/008_watchlist.sql
CREATE TABLE IF NOT EXISTS watchlist (
  key         TEXT PRIMARY KEY,                    -- 'current': the one list
  items       JSONB NOT NULL DEFAULT '[]'::jsonb,  -- [{s: symbol, on: shown on the page}], the last added first
  rev         INTEGER NOT NULL DEFAULT 0,          -- moves with every stored change; a page that holds another number reads the list again
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
