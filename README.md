# ScanRadar — deploy guide

Intraday NSE F&O scanner: Kite Connect WebSocket → 1-min candles with OI → ranking scanner + Chartink-style rule scans → Telegram alerts → dashboard at https://scanradar.tech.

```
ingest/   Kite auto-login (TOTP), universe build, tick→candle, Postgres + Redis, preflight.py
engine/   analytics, ranking, rule engine, Telegram
api/      FastAPI: /api/scan, /api/candles/{sym}, /api/alerts, /ws/scan
web/      dashboard (static)
scans/    rule scans as JSON — drop a file in, no restart needed
db/       TimescaleDB schema
```

## 1. DNS (do this first — certificates need it)

As of 17 Oct 2026 `scanradar.tech` is still on Hostinger's parking nameservers
(`horizon.dns-parking.com` / `orbit.dns-parking.com`) and resolves to the parking
IP `2.57.91.91`. In **hPanel → Domains → scanradar.tech → DNS / Name Servers**
edit the zone (keep Hostinger's nameservers, just change the records):

| Type | Name | Value | Action |
|---|---|---|---|
| A | @ | 200.234.37.207 | replace the parking A record |
| A | www | 200.234.37.207 | replace / add |
| CNAME / A | www → parking | — | delete if present |
| TXT | @ | `v=spf1 -all` | optional, no mail from this domain |

Check from anywhere; proceed only when both return the VPS IP:

```bash
dig +short scanradar.tech A; dig +short www.scanradar.tech A
```

Caddy will retry certificate issuance on its own, so starting the stack before
DNS propagates is harmless, but the dashboard stays unreachable until then.

## 2. VPS prep (once)

```bash
ssh root@200.234.37.207
timedatectl set-timezone Asia/Kolkata
apt update && apt install -y ufw git
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable
docker --version && docker compose version   # pre-installed on the Hostinger Docker image; otherwise: curl -fsSL https://get.docker.com | sh
```

Harden SSH: in `/etc/ssh/sshd_config` set `PasswordAuthentication no` after you've added your key, then `systemctl restart ssh`.

## 3. Deploy

```bash
mkdir -p /opt && cd /opt
git clone https://github.com/heliolabsx-ai/ScanRadar.git scanradar   # private repo: use a GitHub PAT or deploy key
cd /opt/scanradar
bash configure-env.sh      # interactive: asks for every value, hashes the dashboard password, writes .env
```

`configure-env.sh` single-quotes every value (the bcrypt hash contains `$`, which
docker compose would otherwise try to interpolate) and sets mode 600. To edit by
hand instead: `cp .env.example .env && nano .env`, and generate the hash with
`docker run --rm caddy:2.8-alpine caddy hash-password --plaintext '<password>'`.

Kite TOTP secret: Kite web → My profile → Password & security → External 2FA TOTP → *Can't scan? Copy the key*. If you already use an authenticator app, you must re-set up TOTP to see the key again (your phone app keeps working; add the same key there).

Telegram: message @BotFather → `/newbot` → copy the token. Start a chat with your bot, send "hi", then open `https://api.telegram.org/bot<TOKEN>/getUpdates` to read your `chat.id`.

Bring up the data stores, then run the preflight **before** starting the scheduler:

```bash
docker compose up -d --build postgres redis
docker compose build ingest
docker compose run --rm ingest python preflight.py
```

The preflight logs in, builds the universe, pulls daily candles with OI for three
symbols and (during market hours) samples the WebSocket for 20 s to confirm that
futures ticks carry OI and equity ticks carry volume. Fix anything it reports,
then start everything:

```bash
docker compose up -d --build
docker compose logs -f ingest      # watch login + universe + ref load
```

First run on a weekday between 08:55 and 15:30 triggers setup immediately; otherwise it waits for 08:55 next trading day.

## 4. Verify

- `https://scanradar.tech/api/health` → `{"ingest":"ready","ws":"connected",...}` during market hours. While setup runs `ingest` reads `logging in` → `building universe` → `loading daily refs` → `ready`; on failure it reads `error: ...`.
- `docker compose logs ingest` should show `Kite login OK`, `universe: ~200 F&O stocks`, `daily refs: N/N symbols loaded, 0 without prev-day OI`, `ws connected; subscribed ...`, then `flush: N candles persisted` every minute.
- `https://scanradar.tech` → dashboard (basic-auth prompt).
- Telegram: first alert arrives when any scan in `scans/` fires.

## 5. Daily lifecycle

| Time | Action |
|---|---|
| 08:55 | reuse cached token if still valid, else auto-login; instrument dump; previous-day refs (~3 min for ~200 stocks at 0.4 s/call) |
| 09:14 | WebSocket opens; equity ticks in QUOTE mode, futures in FULL mode (OI). Ticks before 09:15 and after 15:30 do not form candles |
| every minute | candles flushed; engine re-ranks and evaluates scans |
| 15:31 | last candle persisted, WebSocket closed, **ingest process exits on purpose** and Docker restarts it (the twisted reactor inside KiteTicker cannot be restarted in-process) |

Logs: `docker compose logs -f engine` shows `scan: N symbols, B bull / R bear, A alerts` each minute.

## 6. First-day runbook

| Symptom | Likely cause | Fix |
|---|---|---|
| `login failed: ...` | wrong KITE_USER_ID / KITE_PASSWORD | fix `.env`, `docker compose restart ingest` |
| `External TOTP is not enabled on this Kite account (accepts ['app_code', 'sms'])` | the account uses the Kite app's own code; a stored secret can never match | Kite web > My profile > Password & security > External 2FA TOTP > Enable, **complete the verification step**, copy the key, rerun `configure-env.sh`. Preflight step 0a shows the account's list; `totp` must be in it |
| `2FA failed: ... Invalid TOTP/App Code. N attempt(s) remain` | wrong key, or VPS clock skew | **stop**: Zerodha locks the account after 5 wrong codes. Preflight step 0b prints the code the stored key generates; it must equal the authenticator app's. `timedatectl` must show synchronised |
| `Connect login stopped redirecting: HTTP 200` | Zerodha changed the login flow (or the API key is inactive / the Kite Connect subscription lapsed) | check developers.kite.trade billing; then fix `ingest/kite_auth.py` |
| `historical ... throttled` repeatedly / refs `N without prev-day OI` | 429 from the historical API | raise `HIST_PACE` in `ingest/main.py`; refs for throttled symbols are retried 4× |
| `futures candle has no 'oi' key` (preflight) | historical add-on not active on the Kite Connect app | enable it in the developer console |
| `ws error 403` / `not started` | token invalid: another login with the same API key (e.g. the official Kite app, a second script) invalidated it | one API key = one live token; don't log in elsewhere with it, or restart ingest after 08:55 |
| `flush: 0 candles persisted` all day | no equity ticks reaching the state map | check `ws connected; subscribed` appeared and that tokens are ints |
| TLS never comes up | DNS still on parking IP | section 1 |

Manual token fallback: set `KITE_PASSWORD=` blank, then `docker compose exec redis redis-cli set kite:access_token <token>` and restart ingest; it validates the token with `profile()` and proceeds.

## 7. History and replay

The dashboard shows any stored session, not just the live one: pick a date in the
header, drag the time slider to see the ranking exactly as the scanner had it at
that minute, switch the chart between 1m/3m/5m/15m/30m/60m/1D, and read the rule
alerts for that day with what each trade did afterwards (return at 15/30/60 min,
target or stop first) plus a per-scan hit rate over the last 20 sessions.

One-time setup after deploying this version (also in the migration file header):

```bash
docker compose exec -T postgres psql -U scanner -d scanner -f /migrations/001_history.sql
```

Load the last 60 calendar days of 1-minute candles (with futures OI) and about a
year of daily bars for the whole universe. Takes about 18 minutes; safe to re-run,
it only fills gaps and never overwrites live-captured candles:

```bash
docker compose run --rm ingest python backfill.py
```

Evening top-up if the live ingest missed anything (run after 15:35):

```bash
docker compose run --rm ingest python backfill.py --days 3
```

The first time a past day is opened the API prepares it in the background (replay
alerts, outcomes, per-minute ranking history; two to four minutes) and the page
polls until it is ready. Limits: backfilled days have no tick-rule volume delta
(the panel shows "—"); futures OI before the current contract became front month
is thin, and the dashboard says so under the sector rail; NSE equities stop
printing at 15:14 in the 2026 calendar while futures run to 15:39, so the slider
parks on the last real bar.

Replay and live use the same analytics code (`core/`). The engine switches to
`core/` after the first clean live day (Phase 2 in the design doc).

## 8. Patterns tab (chart patterns with a recorded confidence)

The **Patterns** tab detects chart patterns on 5-minute bars for every stock,
obeying the same date and time slider as the Scanner. Reversal shapes: double and
triple bottoms and tops, head & shoulders and its inverse. Continuation shapes:
bull and bear flags, rectangles (range breakout / breakdown), ascending and
descending triangles, and the opening-range break (first 15 minutes, break by
10:30, created at the moment it triggers). Every shape shares one lifecycle and
one **Conf** column: the recorded hit rate of that pattern in that score bucket
over the last 42 sessions, with the sample size, so a name never carries more
weight than its own record. For continuation shapes the first two checks flip:
the day must have moved *with* the trade and OI must be building, not unwinding. A row is
**forming** once its second (or third) swing point is confirmed, **triggered**
on the first 5-minute close through the neckline that carries volume (at least
1.5× the median volume of the pattern's own bars; a quiet close through the
neckline leaves the setup forming), with entry = that close, stop = the
pattern's extreme and target = the nearest previous-day pivot beyond the
neckline that is at least one pattern height away, else 1.5× the height, so
R:R varies by setup. **Failed** = a close back through the neckline within
three bars. A shape that re-forms on a failed setup's stop and neckline within
12 bars is labelled **retest** rather than forming. No new trigger is taken after 14:00 (late triggers reached their target 24 % of the
time against 36 % before 10:00; a shape still forming at 14:00 is dropped). Each row has
two targets: **T1**, the measured move, where half is booked, and **T2**, the pivot or
1.5× height, the runner; both are graded and the Conf column reads `T2% / T1 T1%`. The
score counts nine
confirmations: the day already moved at least 1 % by the second point, OI
lower at the second point than the first, trigger volume at least 1.5× the
day's 5-minute average, the sector agreeing with the direction, the trigger
close on the right side of VWAP, exhaustion (the second point's bars traded
less than the first's), breakout volume (the tick behind the gate),
breakout delta (tick-rule delta with the direction; zero on backfilled days) and *with the
tape* (at least 45 % of stocks up on the day for a long, down for a short). The tab opens
on **Trade grade**: recorded hit rate ≥ 45 % in the row's score bucket, score ≥ 5, not
failed; **All** shows everything. Telegram and the desk use the same 45 % floor.
The stats line splits the hit rate by whether the breakout-volume tick was
present. Clicking a row draws the points, neckline, trigger bar and
stop/target zones on the chart, and the panel lists the checks.

Rows for stored days come from the `patterns` table. Populate it (and print the
hit rates) with:

```bash
docker compose run --rm -T api python scripts/backtest_patterns.py --days 60 --note /app/notes/patterns-backtest.md
```

Detector parameters live in `core/patterns.py` (`DEFAULTS`); the tuning and the
numbers behind them are in `docs/superpowers/notes/patterns-backtest-2026-10-18.md`.
Changing the parameters changes the detector hash and the next run replaces the
stored replay rows.

During the session the API process runs a live loop (every minute from 09:20
to 15:20 on trading days, `PATTERNS_LIVE=1`) that writes today's rows, sends one
Telegram per trigger per symbol and kind (`<b>Double bottom · BUY</b>` /
`SELL`, entry, stop, target, R:R, score) and pushes the page to refresh. The
Mac notification fires for new triggers when the bell is on.

Limits: 5-minute bars only; backfilled days use total volume for the volume
check; OI before the previous expiry is thin; mean returns 30 minutes after a
trigger are flat in the backtest even where the hit rate is high, so the target
is a take-profit, not a hold.

## 9. Desk tab (Claude as the intraday desk)

The **Desk** tab puts Claude on top of the scanner. It never trades and never sets
levels: entry, stop, target and size are the system's, Claude only judges.

| Job | When | What you get |
|---|---|---|
| Verdict | every pattern trigger and rule alert, ~20 s after its minute | TAKE / WAIT / SKIP, confidence 1–10, three one-line reasons (✓ ✗ !), an exit rule, optional "book half at"; the same text on Telegram and as a Mac notification |
| Brief | 09:30 and every 15 min to 15:15 | two or three paragraphs on breadth, sectors, top ranks, what the pattern desk did, and a watch list |
| Ask | any time, from the tab | an answer about the session as the slider shows it, ≤120 words |
| Review | 15:40 on a trading day, or the **Run review** button for any stored day | what the rules made at the shown size, where the desk was wrong, one thing for tomorrow, data health |

Claude sees only: the symbol's last twelve 5-minute bars with volume and OI, its
ranking row, sector average, breadth, previous-day levels, the setup's recorded
hit rate and the ticket. Every card says so (`blind to: news · index level · order book`).

Setup (once):

```bash
docker compose exec -T postgres psql -U scanner -d scanner -f /migrations/004_desk.sql
bash configure-env.sh --set ANTHROPIC_API_KEY
docker compose up -d --build api
```

Get the key at console.anthropic.com with **prepaid credit and auto-reload off**:
the credit is the outer ceiling. Inside it, `DESK_BUDGET_INR` (default ₹100 a day)
is a hard stop: briefs pause at 70 % of it, verdicts at 100 %, and the tab's meter
shows the spend. `DESK_MODEL` (default `claude-opus-5-5`; `claude-sonnet-5-5` is
about half the cost, `claude-haiku-5-5` a tenth), `DESK_MIN_SCORE` / `DESK_MIN_RR`
(default 0: every trigger gets a verdict), `DESK_TELEGRAM=0` to keep verdicts off
Telegram, `DESK=0` to switch the desk off. Without a key the tab reads "desk off" and
nothing else changes. The ticket's size is the share count from the Trades settings
(section 12).

Logs: `docker compose logs -f api | grep desk` shows `desk HH:MM: {'verdicts': n, ...}`
and any API error (a wrong key shows as `AuthenticationError`, no credit as
`BadRequestError ... credit balance`). Each call is stored in `desk_calls` with
its context, output, usage and rupee cost.

## 10. Watchlist page (your saved stocks in one place)

**Watchlist** (`/watchlist.html`, the link between Desk and Trades; it replaced the Watch tab
on 13 Dec 2026) is one page for the stocks you save. Search by NSE symbol or sector, add a
stock, tap its chip to show or hide it, ✕ removes it. The list is kept on the server, so the
phone and the Mac show the same one (60 stocks at most). Each shown stock is one row with a
cell per system (PDH, PDL, PDH fade, PDL fade, Inside open, Pattern, and its usual move: the
average biggest rise and fall inside a day over its last 20 sessions), a 5-minute chart with
every entry, stop, target and exit, and a card with the level ladder, the day's story and the
stock's own record. A stored session replays on the page's clock (play, 1× 2× 4×, drag, ← →);
a running session is followed live and read every 15 seconds, and **Go to live** returns to it
after dragging back. If no new candle has arrived for three minutes, or the server stops
answering, the chip reads **Stale** in place of **Live**. **Open chart** shows the dashboard's full chart for the stock at the
clock's minute. The stock panel on the dashboard has an **Add to Watchlist** button.
`GET /api/watchlist?day=&symbols=A,B` serves a session, `GET /api/watchlist/days` the
sessions, `GET` / `POST /api/watchlist/list` the saved list (migration `008_watchlist.sql`).
Nothing on the page places an order or sends a message.

## 11. Screens (daily-timeframe filters)

A screen is a Chartink-style set of conditions on **daily, weekly and monthly** bars. On the
default `"basis": "eod"` it is evaluated on completed daily candles at the previous close, so
the list is fixed for the whole next session, the way an end-of-day Chartink run is used
(the week and month are forming through that close). `"basis": "intraday"` instead treats
today as a forming bar and re-evaluates every minute. Screens live in `screens/*.json` (see `S0101.json`: NR7, red daily candle
below yesterday's close, red week and month, SMA20 < SMA40 < SMA60, volume 1.25× yesterday).
Sides are `{"d": N, "field": open|high|low|close|volume|range}` (N days ago, 0 = today),
`{"w": N, ...}` weeks, `{"m": N, ...}` months, with optional `"sma": n` and `"mul": x`, or
`{"number": x}`. The **Patterns** tab has a `screen:` selector that limits the rows to the
stocks passing the chosen screen at the slider minute. `GET /api/screens` lists them; `GET
/api/screen/S0101?day&at` returns the passing symbols (cached a minute live, a week settled).
Daily history comes from `candles_1d` (backfill), so a screen needs the backfill to have run.

## 12. Trades tab (replay odds, size in shares, day gate)

The **Trades** tab lists every trigger the desk would judge, at its minute: pattern triggers
that clear the desk's score, R:R and confidence floors, and rule alerts with a stop and a
target (one row per scan and symbol an hour). Each row carries:

- **Replays** — the rest of the day re-run 4,000 times from the stock's own last 60 sessions
  of 5-minute bars, plus the same plan on each of those sessions: T1 first / stop first /
  neither by the flat-by time, and one word (odds favour T1, coin flip, odds favour stop,
  cannot resolve by close). A record of past sessions, not a forecast.
- **Shares** — cash shares sized by the max loss at the stop, capped by the share of capital
  in one name.
- **Gate** — PASS or BLOCK under the day rules (max trades a day, day loss limit, no second
  trade in a name that is still open). The day's risk counts only rows logged with **Log as
  paper trade** in the row's drawer (live only). Nothing here places an order.

The gear (or the `₹2,000 / trade` chip in the header) opens the settings: capital, max loss
per trade, day loss limit, max trades, max share of capital in one name, product (intraday,
or delivery = no shorts) and flat-by time. They are stored in Postgres, so the loop, the desk
and every tab size from the same numbers. The day rules apply from `TRADES_RULES_FROM`
(3 Nov 2026); earlier days show replays and shares with "rules not applied". The same odds
appear in the Patterns table's Odds column, on the alert rail, at the end of the Telegram
trigger message (`T1 39 % · stop 42 % · coin flip · 229 sh · PASS`) and in the desk's context.
The odds line arrives with the row, about a minute after the trigger.

Setup (once, outside market hours or after 15:30). Apply the migration, then rebuild the API
and the engine **together** (a fresh install gets the tables from `db/init.sql`):

```bash
cd /opt/scanradar && docker compose exec -T postgres psql -U scanner -d scanner -f /migrations/005_trades.sql
cd /opt/scanradar && docker compose up -d --build --no-deps api engine && docker compose logs --tail 20 api
```

The API log shows `trades loop up`. Never deploy only one of the two: a new engine with an
old API queues the rule-alert Telegrams in `tg:defer:{day}` where nothing sends them, and they
are dropped after 30 minutes. If the deferred messages misbehave, `TRADES_LIVE=0` puts the
engine back on direct Telegram (pattern messages still go out through the API's trades loop):

```bash
cd /opt/scanradar && (grep -q '^TRADES_LIVE=' .env && sed -i "s/^TRADES_LIVE=.*/TRADES_LIVE='0'/" .env || echo "TRADES_LIVE='0'" >> .env) && docker compose up -d --no-deps --force-recreate engine
```

Check the replays against what happened on the stored days (a dry run; `--write` also stores
the rows, `--note` writes the table to `docs/superpowers/notes/`):

```bash
cd /opt/scanradar && docker compose run --rm --no-deps -T api python scripts/backtest_odds.py --days 42
```

## 13. Adding a scan

Create `scans/my_scan.json` (see the two examples). Sides are `{"number": x}`, `{"series": "prev_day_close|prev_day_high|prev_day_low|day_low|day_high"}` (`day_low`/`day_high` = today's extreme over the bars so far, forming candle included — Chartink's `Daily Low` during the session), or `{"off": N, "field": "open|high|low|close|volume|vwap|oi"}` where `off` 0 = forming candle, 1 = last closed, etc. Add `"sma": 13` or `"ema": 20` to an `off` side for a moving average of that field ending at that bar (Chartink's `Sma(Close, 13)`), and `"mul": 3` to any side to scale it (`Sma(Volume, 20) * 3`). `"continuous": true` makes the bar series run across sessions as Chartink's does (yesterday's bars in front of today's, so a rule can fire on the 09:15 bar); without it every session starts empty and a rule needs that many bars of the day first. Timeframes: 1m, 3m, 5m, 15m, 30m, 60m. Give the scan its own trade with `"trade": {"stop": SIDE | {"pct": 0.5}, "target": SIDE | {"pct": 1.2} | {"rr": 2.0}}` (for example the bar-2 high as the stop of a bounce-failure short, target at twice the risk): the engine, the replay, the outcomes, the rail stats, the dashboard R:R and the desk then all use those levels; a scan without `trade`, or a stop that resolves on the wrong side of the entry, falls back to the analytics' pivot levels (`levels: "pivot"` in the alert). `"alert": {"telegram": false}` records fires without messaging, `"telegram": "silent"` sends without a buzz (below); `"desk": false` keeps the scan out of Claude's verdicts. Check a new scan's record before switching either on: `docker compose run --rm -T api python scripts/backtest_scan.py --scan "Name" --days 20`. The engine reloads the folder every minute.

Four optional fields (2 Nov 2026, used by the `PDH_*`/`PDL_*` fade scans):

- `"hours": {"from": "09:20", "to": "11:00"}` — the scan fires only when the minute the bar closed (IST) is from 09:20 up to, not including, 11:00. Both times zero-padded `HH:MM`, `to` after `from`; no block = all day. The engine, the replay and the backtester all honour it.
- `"min_rr": 0` — the scan's own R:R floor for the Trades queue and the desk, in place of `DESK_ALERT_MIN_RR` (1.5); 0 = no floor, so a fade at 1:0.9 still gets its row with odds and shares. A `DESK_MIN_RR` above 0 in `.env` still applies to the desk's verdicts (not to the Trades row).
- `"alert": {"telegram": "silent", "cooldown_min": 400}` — the message arrives without a notification sound (Telegram's `disable_notification`); `cooldown_min` 400 = once per stock per day.
- `"story": {"line": "prev_day_high", "template": "{symbol} broke above PDH {line:,.2f} at {break_at}, ran to {run_px:,.2f} ({run_pct:+.1f} %), first 5m close back below at {at}."}` — a one-line story in the Telegram message. `break_at` is the close time of the first bar today (on the scan's timeframe) that closed through the line (above it for a short scan, below for a long one), `run_px` the extreme since then up to the last closed bar, `run_pct` its % from the line, `at` the fire minute, `symbol` and `line` as named. A template that does not format falls back to the plain message.

A scan file that fails these checks (a malformed `hours`, a negative or non-numeric `min_rr`) is logged and skipped by both the engine and the API; the other scans keep running.

**Updating the code.** Pull and rebuild in one command, outside market hours (after 15:30), with no dashboard page open in between, and run any `backtest_scan.py` only after it:

```bash
cd /opt/scanradar && git pull && docker compose up -d --build --no-deps api engine && docker compose logs --tail 30 engine
```

Scans ship with `git pull` and the containers read `scans/` at once, so between a pull and a rebuild the old API would replay new scans with the old code and the old engine would ignore fields it does not know (`hours`, `silent`). The replay rows carry a hash of the scan file and `ALERT_SCHEMA` (in `api/alerts.py`), so rows the old API built are recomputed after the rebuild; a slip costs a replay recompute, not wrong rows. The log should show no traceback; a scan file the engine cannot use shows up as a `bad scan` line once candles arrive (from 09:15).

## 14. Known limits / to-do

- Auto-login replays Kite's browser flow; if Zerodha changes the login page, fix `ingest/kite_auth.py`.
- Volume delta uses the tick rule (uptick = buy); it is an approximation.
- Previous-day OI comes from the historical API with `oi=True`; on expiry-rollover days the nearest contract changes, so OI % that morning compares against the new contract's prior day.
- NSE holidays: set `NSE_HOLIDAYS=2026-10-20,2026-11-...` in `.env` (comma-separated dates) and restart ingest, api and engine, and the day is skipped. Unlisted holidays are harmless: the scheduler logs in and opens the socket, nothing arrives, and ten minutes after the open the ingest reports **feed silent** once (log, `ingest:status`, Telegram) so a dead feed on a trading day cannot pass unnoticed. The dashboard shows **STALE · last HH:MM** instead of LIVE when the last ranking is older than five minutes, and the ranking snapshot expires after 30 minutes so a previous session is never served as today's.
- Historical backfill / replay / backtest of scans is not included yet — the candles are stored, so it's a query away.
- Kite Connect plan: ₹500/month, top up credits in the developer console before expiry or the 08:55 login fails.
