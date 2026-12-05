/* Practice tab helpers: pure functions (tested in node). Rendering lives in index.html.
   A practice session replays one stored session on a clock that only moves forward. Minutes count from 09:15
   (m = 0). At clock minute t the bars before t are complete and the price on the screen is the open of minute t:
   an order fills there. A stop or a target is met by first touch on 1-minute bars, the entry minute included;
   a bar touching both counts as the stop; a bar that opens beyond the stop fills at its open. Whatever is still
   open at flat-by is closed at the last close before it. Cash shares; costs are 0.10 % of the entry value.
   Finished sessions are kept on the server (api/practice.py); a session in progress stays in the browser. */
(function (root) {
  const MIN0 = 9 * 60 + 15, COST_PCT = 0.10, LAST_M = 375, MIN_BARS = 60;      // 15:30 in minutes from 09:15; the bars that make a session
  const r2 = n => Math.round(n * 100) / 100;
  const hhmm = m => { const t = MIN0 + m; return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
  const toMin = s => { const [h, m] = String(s).split(':').map(Number); return h * 60 + m - MIN0; };
  const dirOf = tr => tr.side === 'long' ? 1 : -1;

  // The API's 1-minute candles of one day as a sparse array by minute: B[m] = {o, h, l, c, v}.
  function bars(candles) {
    const B = [];
    (candles || []).forEach(c => { const m = toMin(String(c.ts).slice(11, 16)); if (m >= 0) B[m] = { o: +c.o, h: +c.h, l: +c.l, c: +c.c, v: +c.v || 0 }; });
    return B;
  }
  // The last close strictly before minute t; null when the stock has not traded yet.
  function lastClose(B, t) { for (let m = Math.min(t, (B || []).length) - 1; m >= 0; m--) if (B[m]) return B[m].c; return null; }
  // The price on the screen at clock minute t: the open of that minute, else the last close before it.
  function priceAt(B, t) { return B && B[t] ? B[t].o : lastClose(B, t); }
  // Is this stored day a session to practise on? A market holiday on which the feed sent a stray tick is stored too
  // (10 Nov 2026 holds one minute): it takes an hour of 1-minute bars between 09:15 and 15:30.
  function playable(B, min) { let n = 0; for (let m = 0; m <= LAST_M && m < (B || []).length; m++) if (B[m]) n++; return n >= (min || MIN_BARS); }
  // The day so far at clock minute t: the price on the screen, the day's high and low (that price included) and VWAP.
  function levelsAt(B, t) {
    let hi = null, lo = null, pv = 0, vv = 0;
    for (let m = 0; m < t && m < (B || []).length; m++) {
      const b = B[m]; if (!b) continue;
      hi = hi == null ? b.h : Math.max(hi, b.h); lo = lo == null ? b.l : Math.min(lo, b.l);
      pv += (b.h + b.l + b.c) / 3 * b.v; vv += b.v;
    }
    const px = priceAt(B, t);
    if (px != null) { hi = hi == null ? px : Math.max(hi, px); lo = lo == null ? px : Math.min(lo, px); }
    return { px, hi, lo, vwap: vv ? pv / vv : null };
  }

  // A plan against the price on the screen: the stop on the losing side, the target (optional) on the winning side.
  function plan(side, entry, stop, target) {
    const long = side === 'long', num = x => typeof x === 'number' && isFinite(x) && x > 0;
    if (!num(entry)) return { ok: false, why: 'no price yet' };
    if (!num(stop)) return { ok: false, why: 'set a stop' };
    if (long ? stop >= entry : stop <= entry) return { ok: false, why: long ? 'a long needs its stop below the price' : 'a short needs its stop above the price' };
    if (target != null && (!num(target) || (long ? target <= entry : target >= entry))) return { ok: false, why: long ? "a long's target must be above the price" : "a short's target must be below the price" };
    const risk = Math.abs(entry - stop), reward = target != null ? Math.abs(target - entry) : null;
    return { ok: true, why: '', risk, reward, rr: reward != null ? reward / risk : null };
  }

  // A trade at the moment it is placed. stop0 is the first stop: R is always counted on it.
  function open(o) {
    return { id: o.id, sym: o.sym, side: o.side, shares: o.shares, entry: o.entry, entryM: o.m, stop0: o.stop, stop: o.stop, target: o.target == null ? null : o.target,
      exit: null, exitM: null, reason: null, mfe: 0, mae: 0, from: o.from || null, broke: o.broke || null, edits: [] };
  }
  // Move the stop or the target of an open trade at clock minute m; px = the price on the screen. '' or why not.
  function amend(tr, m, px, stop, target) {
    const p = plan(tr.side, px, stop, target == null ? null : target);
    if (!p.ok) return p.why;
    const tg = target == null ? null : target;
    if (stop === tr.stop && tg === tr.target) return '';
    tr.edits.push({ m, stop, target: tg, wider: tr.side === 'long' ? stop < tr.stop : stop > tr.stop });
    tr.stop = stop; tr.target = tg;
    return '';
  }

  // One completed 1-minute bar against an open trade: {px, reason} when it ends the trade, else null. Keeps the
  // best and the worst move from the entry (in price) while the trade was on.
  function stepBar(tr, b) {
    const long = tr.side === 'long';
    const hitStop = long ? b.l <= tr.stop : b.h >= tr.stop;
    const hitTgt = tr.target != null && (long ? b.h >= tr.target : b.l <= tr.target);
    if (hitStop) {
      const gap = long ? b.o < tr.stop : b.o > tr.stop, px = gap ? b.o : tr.stop;
      tr.mae = Math.max(tr.mae, long ? tr.entry - px : px - tr.entry);
      return { px, reason: 'stop' };
    }
    const fav = long ? b.h - tr.entry : tr.entry - b.l, adv = long ? tr.entry - b.l : b.h - tr.entry;
    tr.mfe = Math.max(tr.mfe, hitTgt ? Math.abs(tr.target - tr.entry) : fav); tr.mae = Math.max(tr.mae, adv);
    return hitTgt ? { px: tr.target, reason: 'target' } : null;
  }

  // Close a trade at px, booked at minute m. gross and net in rupees, r = net over the rupees risked at the first stop.
  function close(tr, px, m, reason, costPct) {
    const d = dirOf(tr), risk = Math.abs(tr.entry - tr.stop0) * tr.shares;
    tr.exit = px; tr.exitM = m; tr.reason = reason;
    tr.gross = r2((px - tr.entry) * d * tr.shares);
    tr.cost = r2(tr.entry * tr.shares * (costPct == null ? COST_PCT : costPct) / 100);
    tr.net = r2(tr.gross - tr.cost);
    tr.r = risk ? r2(tr.net / risk) : null;
    tr.pct = r2((px / tr.entry - 1) * d * 100);
    return tr;
  }
  // An open trade at the price on the screen: rupees before costs and R on the first stop.
  function mark(tr, px) {
    const d = dirOf(tr), dist = Math.abs(tr.entry - tr.stop0);
    return px == null ? { gross: 0, r: 0 } : { gross: r2((px - tr.entry) * d * tr.shares), r: dist ? r2((px - tr.entry) * d / dist) : 0 };
  }

  // Move a session's clock from ses.t to `to` (never back, never past flat-by), one minute at a time: each completed
  // bar is run against the trades that were on in that minute. At flat-by whatever is open is closed at the last
  // close before it and the session is done. Returns the exits it made: [{m, id, sym, reason, px}], m = the minute
  // the exit is booked (the touching bar's close).
  function advance(ses, barsBy, to) {
    const ev = [], end = Math.min(to, ses.flatM);
    for (let m = ses.t; m < end; m++) {
      ses.trades.forEach(tr => {
        if (tr.exit != null || tr.entryM > m) return;
        const b = (barsBy[tr.sym] || [])[m]; if (!b) return;
        const x = stepBar(tr, b);
        if (x) { close(tr, x.px, m + 1, x.reason, ses.costPct); ev.push({ m: m + 1, id: tr.id, sym: tr.sym, reason: x.reason, px: x.px }); }
      });
      ses.t = m + 1;
    }
    if (ses.t >= ses.flatM && !ses.done) {
      ses.trades.forEach(tr => {
        if (tr.exit != null) return;
        const px = lastClose(barsBy[tr.sym], ses.flatM);
        close(tr, px == null ? tr.entry : px, ses.flatM, 'flat', ses.costPct); ev.push({ m: ses.flatM, id: tr.id, sym: tr.sym, reason: 'flat', px: tr.exit });
      });
      ses.done = true;
    }
    return ev;
  }

  // What the rest of the day did after a trade was closed, up to flat-by, in R on the first stop before costs:
  // the best price in its favour, where the day ended, and (for a trade closed by hand) what its own last stop
  // and target would have done.
  function after(tr, B, flatM) {
    if (tr.exit == null) return null;
    const d = dirOf(tr), dist = Math.abs(tr.entry - tr.stop0), R = px => dist ? r2((px - tr.entry) * d / dist) : null;
    const byHand = tr.reason === 'manual';
    let best = null, bestM = null, held = null;
    for (let m = tr.exitM; m < flatM && m < (B || []).length; m++) {
      const b = B[m]; if (!b) continue;
      const fav = tr.side === 'long' ? b.h : b.l;
      if (best == null || (fav - best) * d > 0) { best = fav; bestM = m; }
      if (byHand && !held) { const x = stepBar(Object.assign({}, tr, { mfe: 0, mae: 0 }), b); if (x) held = { reason: x.reason, m: m + 1, r: R(x.px) }; }
    }
    const end = lastClose(B, flatM);
    if (byHand && !held) held = { reason: 'flat', m: flatM, r: end == null ? null : R(end) };
    return { bestR: best == null ? null : R(best), bestM, endR: end == null ? null : R(end), held: byHand ? held : null };
  }

  // The day so far, counted as the Trades tab counts it: every practice trade is a taken trade. Open risk is at
  // the trade's present stop (nothing once the stop is at or past the entry).
  function ledger(trades, settings) {
    let committed = 0, realised = 0, losses = 0; const openAt = {};
    (trades || []).forEach(tr => {
      if (tr.exit == null) { committed += Math.max(0, (tr.entry - tr.stop) * dirOf(tr)) * tr.shares; openAt[tr.sym] = hhmm(tr.entryM); }
      else { realised += tr.net; if (tr.net < 0) losses -= tr.net; }
    });
    const taken = (trades || []).length, closed = taken >= settings.max_trades || committed + losses + settings.max_loss > settings.day_loss;
    return { committed: r2(committed), realised: r2(realised), realised_losses: r2(losses), taken, open: openAt,
      gate_state: closed ? 'CLOSED' : 'OPEN', room_inr: Math.max(r2(settings.day_loss - committed - losses), 0) };
  }
  const NO_SHARES = { zero_distance: 'stop equals entry', delivery_no_short: 'delivery: no shorts', position_cap: 'position cap leaves no shares', max_loss: 'max loss leaves no shares' };
  const rupees = n => '₹' + Math.round(n).toLocaleString('en-IN');
  // PASS or BLOCK for a new trade, on the day gate's rules (core/gate.py). hard = it cannot be placed at all (no
  // shares, already in the stock): those come first, so the reason shown is the one that stops the order. Max trades
  // and day risk are day rules, his to break knowingly.
  function gate(p, state, settings) {
    if (!p.shares) return { state: 'BLOCK', reason: NO_SHARES[p.limited_by] || 'no shares', hard: true };
    if (state.open[p.sym]) return { state: 'BLOCK', reason: `already in ${p.sym} since ${state.open[p.sym]}`, hard: true };
    if (state.taken >= settings.max_trades) return { state: 'BLOCK', reason: `${state.taken} trades today`, hard: false };
    const used = state.committed + state.realised_losses;
    if (used + p.risk_inr > settings.day_loss) return { state: 'BLOCK', reason: `${rupees(used)} of ${rupees(settings.day_loss)} day risk committed`, hard: false };
    return { state: 'PASS', reason: '', hard: false };
  }

  const sum = (list, k) => r2(list.reduce((s, t) => s + (t[k] || 0), 0));
  function tally(list) {
    const n = list.length, wins = list.filter(t => t.net > 0), losses = list.filter(t => t.net < 0);
    return { n, wins: wins.length, losses: losses.length, winPct: n ? Math.round(wins.length / n * 100) : null,
      gross: sum(list, 'gross'), cost: sum(list, 'cost'), net: sum(list, 'net'), r: sum(list, 'r'), avgR: n ? r2(sum(list, 'r') / n) : null,
      avgWinR: wins.length ? r2(sum(wins, 'r') / wins.length) : null, avgLossR: losses.length ? r2(sum(losses, 'r') / losses.length) : null };
  }
  // A session's card from its closed trades: the whole, each side, how the trades ended, and the rules broken.
  function report(trades) {
    const done = (trades || []).filter(t => t.exit != null), of = (k, v) => done.filter(t => t[k] === v);
    return { all: tally(done), long: tally(of('side', 'long')), short: tally(of('side', 'short')),
      reasons: { target: of('reason', 'target').length, stop: of('reason', 'stop').length, manual: of('reason', 'manual').length, flat: of('reason', 'flat').length },
      broke: done.filter(t => t.broke).length, widened: done.filter(t => (t.edits || []).some(e => e.wider)).length };
  }
  // Every finished session together.
  function lifetime(sessions) {
    const list = sessions || [];
    return Object.assign(report([].concat(...list.map(s => s.trades || []))), { sessions: list.length });
  }

  // A finished session as the server keeps it (POST /api/practice/sessions): the clock and the page's own marks are left out.
  function record(ses) {
    return { id: ses.id, day: ses.day, startedAt: ses.startedAt, endedAt: ses.endedAt, endM: ses.endM, settings: ses.settings, trades: ses.trades };
  }
  // The record on the screen: the server's sessions plus the finished ones it has not taken yet (kept in this browser,
  // marked unsent), the last finished first. A session the server has is shown from the server.
  function history(server, unsent) {
    const have = new Set((server || []).map(s => s.id));
    const local = (unsent || []).filter(s => !have.has(s.id)).map(s => Object.assign({}, s, { unsent: true }));
    return (server || []).concat(local).sort((a, b) => a.endedAt < b.endedAt ? 1 : a.endedAt > b.endedAt ? -1 : 0);
  }

  // The finished sessions the server has not taken yet (localStorage practice.unsent), shared by every tab of the
  // browser: what is stored now joined with what this tab holds, one record added or dropped. Never one tab's list
  // written over another's. Sending is an upsert by id, so a record that comes back from another tab's copy is only
  // sent once more.
  function outbox(stored, mine, add, dropId) {
    const by = new Map(), list = x => Array.isArray(x) ? x : [];
    list(stored).concat(list(mine), add ? [add] : []).forEach(s => { if (s && s.id && Array.isArray(s.trades)) by.set(s.id, s); });
    if (dropId != null) by.delete(dropId);
    return [...by.values()].sort((a, b) => a.endedAt < b.endedAt ? 1 : a.endedAt > b.endedAt ? -1 : 0);
  }

  root.ScanPractice = { MIN0, COST_PCT, hhmm, toMin, bars, lastClose, priceAt, playable, levelsAt, plan, open, amend, stepBar, close, mark, advance, after, ledger, gate, report, lifetime, record, history, outbox };
})(typeof window !== 'undefined' ? window : globalThis);
