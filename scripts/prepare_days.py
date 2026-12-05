#!/usr/bin/env python
"""Prepare every stored session once, so the first view of an old day does not wait: replay alarms, outcomes,
patterns, trade rows, ranking history (what the API does on the first view of a day, a few minutes each).

    docker compose exec -T api python scripts/prepare_days.py            # every stored session, the newest first
    docker compose exec -T api python scripts/prepare_days.py --days 20  # only the last 20

It asks the API for each day's Alarms board and waits until the board no longer says "pending", one day at a time,
so the work goes through the API's own queue (never two preparations of one day at once). A prepared day answers at
once and is skipped. Run it outside market hours: an unprepared day keeps one core busy for 3 to 4 minutes.
"""
import argparse, json, sys, time, urllib.error, urllib.request


def get(base: str, path: str, timeout: int = 180) -> dict:
    with urllib.request.urlopen(base + path, timeout=timeout) as r:
        return json.loads(r.read())


def prepare(base: str, day: str, wait: int, every: int = 10, out=print) -> str:
    """ready | timeout | skipped: <why> | error: <why>. Polls the day's board until it is no longer pending."""
    t0 = time.time()
    while True:
        try:
            body = get(base, f"/api/alarms?day={day}&at=15:30")
        except urllib.error.HTTPError as e:
            why = e.read()[:200].decode("utf-8", "replace")
            return f"skipped: {why}" if e.code == 400 else f"error: {e.code} {why}"      # 400 = a session still running
        except Exception as e:  # noqa: BLE001  a slow answer while a preparation runs: ask again
            if time.time() - t0 > wait:
                return f"error: {e}"
            time.sleep(every)
            continue
        if not body.get("pending"):
            out(f"{day} ready: {len(body.get('rows') or [])} rows ({time.time() - t0:.0f} s)")
            return "ready"
        if time.time() - t0 > wait:
            return "timeout"
        time.sleep(every)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--api", default="http://127.0.0.1:8000", help="the API's address (inside the api container the default is right)")
    ap.add_argument("--days", type=int, default=0, help="only the last N stored sessions (default: all)")
    ap.add_argument("--wait", type=int, default=1800, help="seconds to wait for one day before moving on")
    a = ap.parse_args()
    days = sorted(get(a.api, "/api/days")["days"], reverse=True)
    if a.days > 0:
        days = days[:a.days]
    say = lambda s: print(s, flush=True)
    say(f"{len(days)} sessions, {days[-1] if days else '-'} to {days[0] if days else '-'}")
    t0, bad = time.time(), []
    for i, day in enumerate(days, 1):
        res = prepare(a.api, day, a.wait, out=lambda s: say(f"{i}/{len(days)} {s}"))
        if res != "ready":
            say(f"{i}/{len(days)} {day} {res}")
            if not res.startswith("skipped"):
                bad.append(day)
    say(f"done in {(time.time() - t0) / 60:.0f} min; not ready: {', '.join(bad) or 'none'}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
