/* Watchlist page helpers (web/watchlist.html): pure functions, tests in tests/web/test_watchlist.mjs. Rendering lives in
   watchlist-page.js; the data come from GET /api/watchlist (api/watchlist.py).
   A stock x = {s, sec, pc, ph, pl, av, poi, U, F, hu, hd, o, h, l, c, v, oi}: 375 one-minute bars from 09:15, yesterday's
   close / high / low, the 20-day average 1-minute volume, OI against yesterday in 0.01 %, its usual rise U and usual fall F
   (average biggest rise / fall inside the day over its 20 sessions before), and those 20 legs (hu, hd).
   The clock t counts minutes from 09:15: the bars before floor(t) are complete, the price is inside bar floor(t). */
(function (root) {
  const END = 375, OPEN = 555;
  const hhmm = m => { const t = Math.max(0, Math.round(m)) + OPEN; return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
  const mins = s => +s.slice(0, 2) * 60 + (+s.slice(3, 5)) - OPEN;
  const fmt = (n, d) => n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-IN', { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d });
  const sg = (n, d) => n == null || !isFinite(n) ? '—' : (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(d == null ? 2 : d) + ' %';
  const mult = x => x == null || !isFinite(x) ? '—' : x >= 9.95 ? '9.9+×' : x.toFixed(1) + '×';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const KIND = { double_bottom: 'Double bottom', triple_bottom: 'Triple bottom', double_top: 'Double top', triple_top: 'Triple top',
    inv_head_shoulders: 'Inverse head & shoulders', head_shoulders: 'Head & shoulders', bull_flag: 'Bull flag', bear_flag: 'Bear flag',
    range_break_long: 'Range breakout', range_break_short: 'Range breakdown', asc_triangle: 'Ascending triangle', desc_triangle: 'Descending triangle',
    orb_long: 'Opening range break up', orb_short: 'Opening range break down' };
  const SHORT = { double_bottom: 'Dbl bottom', triple_bottom: 'Tpl bottom', double_top: 'Dbl top', triple_top: 'Tpl top', inv_head_shoulders: 'Inv H&S',
    head_shoulders: 'H&S', bull_flag: 'Bull flag', bear_flag: 'Bear flag', range_break_long: 'Range ▲', range_break_short: 'Range ▼',
    asc_triangle: 'Asc triangle', desc_triangle: 'Desc triangle', orb_long: 'ORB ▲', orb_short: 'ORB ▼' };

  // Odometer: the characters of the price with a flag on the ones that changed since the last print.
  function digits(prev, next, d) {
    const a = prev == null ? '' : fmt(prev, d), b = fmt(next, d), pad = a.padStart(b.length, ' ');
    return b.split('').map((ch, i) => ({ ch, changed: pad[i] !== ch }));
  }

  // Per-minute series of one stock: the day's extremes, VWAP, cumulative volume, the biggest rise and fall so far
  // (a rise inside one bar counts only if the bar closed up, a fall only if it closed down), and the first minute of
  // each event: u1 / u2 = a close one / two usual rises above the day's low, d1 / d2 the same for the fall,
  // phT / plT = the first touch of yesterday's high / low, phC / plC = the first 1-minute close through it.
  function prep(x) {
    const n = END, hi = new Float64Array(n), lo = new Float64Array(n), hiAt = new Int16Array(n), loAt = new Int16Array(n);
    const vw = new Float64Array(n), cv = new Float64Array(n), legU = new Float64Array(n), legD = new Float64Array(n);
    const U = x.U > 0 ? x.U : null, F = x.F > 0 ? x.F : null, ev = { u1: -1, u2: -1, d1: -1, d2: -1, phT: -1, plT: -1, phC: -1, plC: -1 };
    let a = Infinity, b = -Infinity, ai = 0, bi = 0, pu = 0, pd = 0, sv = 0, spv = 0;
    for (let i = 0; i < n; i++) {
      const o = x.o[i], h = x.h[i], l = x.l[i], c = x.c[i], v = x.v[i] || 0;
      let u = c >= o ? h / l - 1 : 0, d = c <= o ? 1 - l / h : 0;
      if (i > 0) { u = Math.max(u, h / a - 1); d = Math.max(d, 1 - l / b); }
      pu = Math.max(pu, u * 100); pd = Math.max(pd, d * 100); legU[i] = pu; legD[i] = pd;
      if (l < a) { a = l; ai = i; } if (h > b) { b = h; bi = i; }
      lo[i] = a; hi[i] = b; loAt[i] = ai; hiAt[i] = bi;
      sv += v; spv += (h + l + c) / 3 * v; cv[i] = sv; vw[i] = sv ? spv / sv : c;
      const rise = (c / a - 1) * 100, fall = (1 - c / b) * 100;
      if (U) { if (ev.u1 < 0 && rise >= U) ev.u1 = i; if (ev.u2 < 0 && rise >= 2 * U) ev.u2 = i; }
      if (F) { if (ev.d1 < 0 && fall >= F) ev.d1 = i; if (ev.d2 < 0 && fall >= 2 * F) ev.d2 = i; }
      if (ev.phT < 0 && h > x.ph) ev.phT = i; if (ev.plT < 0 && l < x.pl) ev.plT = i;
      if (ev.phC < 0 && c > x.ph) ev.phC = i; if (ev.plC < 0 && c < x.pl) ev.plC = i;
    }
    let orH = -Infinity, orL = Infinity; for (let i = 0; i < 15; i++) { orH = Math.max(orH, x.h[i]); orL = Math.min(orL, x.l[i]); }
    return Object.assign({}, x, { U, F, hi, lo, hiAt, loAt, vw, cv, legU, legD, ev, orH, orL, mid: (x.ph + x.pl) / 2 });
  }

  // The price inside minute k after the fraction f of it: open, low, high, close on an up bar; open, high, low, close on a down bar.
  function within(x, k, f) {
    const o = x.o[k], h = x.h[k], l = x.l[k], c = x.c[k], p = c >= o ? [o, l, h, c] : [o, h, l, c];
    const s = Math.min(2.999, Math.max(0, f * 3)), j = Math.floor(s);
    return p[j] + (p[j + 1] - p[j]) * (s - j);
  }

  function oiLabel(oiPct, trend) {
    if (oiPct >= 0.5) return trend >= 0 ? ['LONG BUILD-UP', 'bull'] : ['SHORT BUILD-UP', 'bear'];
    if (oiPct <= -0.5) return trend >= 0 ? ['SHORT COVERING', 'bull'] : ['LONG UNWINDING', 'bear'];
    return ['NEUTRAL', 'mut'];
  }

  // Everything about a stock at clock t, from complete bars only; the price alone moves inside the forming minute.
  function at(S, t) {
    const k = Math.max(0, Math.min(END, Math.floor(t))), i = k - 1;
    const px = k >= END ? S.c[END - 1] : within(S, k, t - k);
    const hi = i >= 0 ? Math.max(S.hi[i], px) : px, lo = i >= 0 ? Math.min(S.lo[i], px) : px;
    const oi = i >= 0 ? S.oi[i] / 100 : 0, look = Math.min(30, Math.max(0, i)), trend = i >= 0 ? S.c[i] - S.o[i - look] : 0, ol = oiLabel(oi, trend);
    const legU = Math.max(i >= 0 ? S.legU[i] : 0, (px / lo - 1) * 100), legD = Math.max(i >= 0 ? S.legD[i] : 0, (1 - px / hi) * 100);
    return { k, i, px, pct: (px / S.pc - 1) * 100, hi, lo, vwap: i >= 0 ? S.vw[i] : px, oi, oiLabel: ol[0], oiCls: ol[1],
      rvol: i >= 0 && S.av ? S.cv[i] / (S.av * (i + 1)) : null, legU, legD, ru: S.U ? legU / S.U : null, rd: S.F ? legD / S.F : null,
      uh: S.U ? lo * (1 + S.U / 100) : null, ul: S.F ? hi * (1 - S.F / 100) : null, or: k >= 15 ? [S.orL, S.orH] : null };
  }

  // A trade as the clock sees it: open with the result so far, or closed at its level / at flat-by.
  // r = {long, entry, stop, tgt, hit, x (the minute it closed), xp}. p / pe = the price / the entry on the stop-to-target track.
  function trade(r, k, px) {
    const closed = r.hit != null && r.x != null && k >= r.x;
    const last = closed ? (r.xp != null ? r.xp : r.hit === 'target' ? r.tgt : r.stop) : px;
    const span = r.tgt - r.stop, cl = v => Math.max(0, Math.min(1, v));
    return { state: closed ? (r.hit === 'none' ? 'flat' : r.hit) : 'open', g: (r.long ? last / r.entry - 1 : 1 - last / r.entry) * 100,
      p: span ? cl((last - r.stop) / span) : 0, pe: span ? cl((r.entry - r.stop) / span) : 0, x: closed ? r.x : null, last };
  }
  const DONE = { target: 'target', stop: 'stopped', flat: 'flat' };

  // One alarm, one row. The board can hold a live row and its replay copy: the site merges them within 60 s, and a live
  // alarm that rang a minute late sits 62 to 64 s from its copy. A replay alert row within 3 minutes of a live row of the
  // same stock and column is that copy; the live row (the one that rang) stays. Pattern rows are never merged.
  // The live row that stays carries `bar`, the minute of its copy: the minute the rule's bar closed.
  function merge(rows) {
    const live = {}, copy = {}, key = r => r.s + '|' + r.col, near = (a, b) => Math.abs(a - b) <= 3;
    rows.forEach(r => { if (r.origin === 'live' && r.col !== 'pat') (live[key(r)] = live[key(r)] || []).push(r.m); });
    rows.forEach(r => { if (r.origin === 'replay' && r.col !== 'pat' && (live[key(r)] || []).some(m => near(m, r.m))) (copy[key(r)] = copy[key(r)] || []).push(r.m); });
    const out = [];
    rows.forEach(r => {
      if (r.col === 'pat') { out.push(r); return; }
      const c = (copy[key(r)] || []).filter(m => near(m, r.m));
      if (r.origin === 'replay' && c.length && (live[key(r)] || []).some(m => near(m, r.m))) return;
      out.push(r.origin === 'live' && c.length ? Object.assign({}, r, { bar: c.sort((a, b) => Math.abs(a - r.m) - Math.abs(b - r.m))[0] }) : r);
    });
    return out;
  }
  // The board rows as the page reads them. A break note ("above PDH", "below PDL") is a fact about the bar, so it reads at
  // the bar's close even when the live note rang a minute late; a trade alarm keeps the minute and the price it rang at.
  function board(rows) {
    return merge(rows).map(r => (r.col === 'pdh_brk' || r.col === 'pdl_brk') && r.bar != null ? Object.assign({}, r, { m: r.bar }) : r);
  }

  // A board row or an Inside open row as a trade.
  function asTrade(r) {
    return Object.assign({}, r, { long: r.side === 'long', entry: r.px, x: typeof r.x === 'string' ? mins(r.x) : r.x });
  }

  // T1 or the stop, whichever a 1-minute bar touches first from the trigger bar (a bar touching both = the stop), to flat-by.
  function patResult(S, p, flat) {
    const T = p.t1 != null ? p.t1 : p.t2;
    if (p.t == null || p.entry == null || T == null || p.stop == null) return null;
    const long = p.side === 'long';
    for (let i = Math.max(0, p.t); i < flat; i++) {
      if (long ? S.l[i] <= p.stop : S.h[i] >= p.stop) return { hit: 'stop', x: i + 1, xp: p.stop };
      if (long ? S.h[i] >= T : S.l[i] <= T) return { hit: 'target', x: i + 1, xp: T };
    }
    return { hit: 'none', x: flat, xp: S.c[flat - 1] };
  }
  const patTrade = p => ({ long: p.side === 'long', side: p.side, entry: p.entry, stop: p.stop, tgt: p.t1 != null ? p.t1 : p.t2, m: p.t,
    hit: p.res ? p.res.hit : null, x: p.res ? p.res.x : null, xp: p.res ? p.res.xp : null });
  // The board row of a pattern trigger: its ref names the stock, the kind and the minute the pattern formed.
  const patRow = (rows, p) => rows.find(r => r.col === 'pat' && r.ref === `pattern:${p.s}|${p.kind}|${hhmm(p.f)}`) || null;
  // The state of a pattern at minute k from its snapshots [[minute, state], ...]: null before it formed.
  function patState(p, k) { let s = null, m = null; for (const e of p.st) { if (e[0] <= k) { s = e[1]; m = e[0]; } else break; } return s ? { s, m } : null; }

  // ---- one cell per system: {cls, w (the word), d (the detail), ...} ----
  function tradeCell(r, sn) {
    const tr = trade(r, sn.k, sn.px), open = tr.state === 'open';
    return { cls: open ? (r.long ? 'bull' : 'bear') : tr.state === 'target' ? 'bull' : tr.state === 'stop' ? 'bear' : 'mut',
      w: `${r.long ? 'BUY' : 'SELL'} ${hhmm(r.m)}`, d: open ? `open ${sg(tr.g)}` : `${DONE[tr.state]} ${hhmm(tr.x)}`, tr, row: r, fired: true, open };
  }
  function lineCell(S, sn, E, up) {
    const L = up ? S.ph : S.pl, note = E.rows.find(r => r.col === (up ? 'pdh_brk' : 'pdl_brk') && r.m <= sn.k);
    const beyond = up ? sn.px > L : sn.px < L, dist = (sn.px / L - 1) * 100, touched = up ? sn.hi > L : sn.lo < L;
    const at = `${fmt(L)} · ${sg(dist)}`;
    if (note) return beyond ? { cls: up ? 'bull' : 'bear', w: up ? 'above' : 'below', d: `${at} · since ${hhmm(note.m)}`, note, beyond, L, dist }
      : { cls: 'am', w: 'came back', d: `${at} · broke ${hhmm(note.m)}`, note, beyond, L, dist };
    if (beyond) return { cls: up ? 'bull' : 'bear', w: up ? 'above' : 'below', d: `${at} · ${!up && sn.k >= 105 ? 'after 11:00, no note' : 'no 5m close yet'}`, beyond, L, dist };
    if (touched) return { cls: 'mut', w: 'touched', d: `${at} · back ${up ? 'below' : 'above'}`, touched, L, dist };
    return { cls: 'mut', w: up ? 'below' : 'above', d: at, L, dist };
  }
  function fadeCell(S, sn, E, up) {
    const L = up ? S.ph : S.pl, r = E.rows.find(x => x.col === (up ? 'pdh_fade' : 'pdl_fade') && x.m <= sn.k);
    if (r) return tradeCell(r, sn);
    if (sn.px <= 1000) return { cls: 'mut', w: '—', d: 'price under ₹1,000' };
    const note = E.rows.find(x => x.col === (up ? 'pdh_brk' : 'pdl_brk') && x.m <= sn.k);
    if (!up && sn.k >= 105) return { cls: 'mut', w: '—', d: note ? 'no fade by 11:00' : 'only 09:20 to 11:00' };
    if (!note) return { cls: 'mut', w: '—', d: 'no break yet' };
    const run = up ? (sn.hi / L - 1) * 100 : (1 - sn.lo / L) * 100, need = up ? 0.3 : 1, ok = run > need;
    return { cls: 'am', w: 'watching', d: ok ? `ran ${run.toFixed(1)} % · needs a 5m close back` : `ran ${run.toFixed(1)} % of ${need.toFixed(1)} %`, watch: true, run, need, ok, note };
  }
  function ioCell(S, sn, E, io) {
    const r = E.rows.find(x => x.col === 'io_long' || x.col === 'io_short');
    if (sn.k < io.fire) {
      const inside = sn.hi < S.ph && sn.lo > S.pl;
      if (sn.px <= 2000) return { cls: 'mut', w: '—', d: 'price under ₹2,000' };
      return inside ? { cls: 'am', w: 'inside so far', d: 'decided at 09:20', forming: true } : { cls: 'mut', w: 'outside', d: sn.hi >= S.ph ? 'above PDH already' : 'below PDL already' };
    }
    if (r && r.m <= sn.k) return Object.assign(tradeCell(r, sn), { star: r.star, rank: r.rank, of: r.of, mkt: r.mkt });
    if (io.wait) return { cls: 'am', w: 'deciding…', d: 'the 09:20 list is being read', forming: true };      // live, in the minute the engine decides
    if (E.why) return { cls: 'mut', w: 'no alarm', d: E.why };
    return { cls: 'mut', w: '—', d: 'under ₹2,000 at 09:20' };
  }
  function patCell(S, sn, E) {
    const all = E.pats.map(p => ({ p, q: patState(p, sn.k) })).filter(v => v.q);
    const vis = all.filter(v => v.q.s !== 'gone');
    if (!vis.length) return { cls: 'mut', w: '—', d: all.length ? 'earlier shape dropped' : 'none so far', list: [] };
    const rk = s => s === 'forming' || s === 'retest' ? 0 : s === 'triggered' ? 1 : 2;
    vis.sort((a, b) => rk(a.q.s) - rk(b.q.s) || b.q.m - a.q.m);
    const { p, q } = vis[0], long = p.side === 'long', name = SHORT[p.kind] || p.kind;
    let c;
    if (q.s === 'forming' || q.s === 'retest') c = { cls: 'am', w: name, d: `${q.s} · ${long ? 'above' : 'below'} ${fmt(p.neck)}`, forming: true };
    else {
      const tr = p.res ? trade(patTrade(p), sn.k, sn.px) : null;
      if (tr && tr.state !== 'open') c = { cls: tr.state === 'target' ? 'bull' : tr.state === 'stop' ? 'bear' : 'mut', w: name, d: `${tr.state === 'target' ? 'T1' : DONE[tr.state]} ${hhmm(tr.x)}`, tr };
      else if (q.s === 'failed') c = { cls: 'bear', w: name, d: `failed ${hhmm(q.m)}`, tr };
      else c = { cls: long ? 'bull' : 'bear', w: name, d: `${long ? 'BUY' : 'SELL'} ${hhmm(p.t)}${tr ? ' · ' + sg(tr.g) : ''}`, tr, open: true };
    }
    return Object.assign(c, { p, q, list: vis, n: vis.length });
  }
  function usualCell(S, sn) {
    if (!S.U || !S.F) return { cls: 'mut', w: '—', w2: '', cu: 'mut', cd: 'mut', d: 'under 20 sessions', none: true };
    const lv = x => x >= 2 ? 'am' : x >= 1 ? 'fg' : 'mut';
    return { cls: lv(Math.max(sn.ru, sn.rd)), w: `▲ ${mult(sn.ru)}`, w2: `▼ ${mult(sn.rd)}`, cu: lv(sn.ru), cd: lv(sn.rd),
      d: `avg up ${S.U.toFixed(1)} % · down ${S.F.toFixed(1)} %`, ru: sn.ru, rd: sn.rd };
  }
  const COLS = [['pdh', 'PDH', 'pdh_brk'], ['pdl', 'PDL', 'pdl_brk'], ['pdhf', 'PDH fade', 'pdh_fade'], ['pdlf', 'PDL fade', 'pdl_fade'],
    ['io', 'Inside open', 'io_long'], ['pat', 'Pattern', 'pat'], ['um', 'Usual move', null]];
  function cells(S, sn, E, io) {
    return { pdh: lineCell(S, sn, E, true), pdl: lineCell(S, sn, E, false), pdhf: fadeCell(S, sn, E, true), pdlf: fadeCell(S, sn, E, false),
      io: ioCell(S, sn, E, io), pat: patCell(S, sn, E), um: usualCell(S, sn) };
  }
  // The other alarms of the board on this stock (B0101, PDL 10:05 short, ...), as trades.
  const others = (E, k) => E.rows.filter(r => r.col.indexOf('scan:') === 0 && r.m <= k);

  // ---- entry and exit: every trade of a stock as the clock sees it, and the plans still waiting for their trigger ----
  // A trade: {id, kind 'trade', name, long, m (entry minute), entry, stop, tgt, tl, state open|target|stop|flat, g (% so far or final),
  //   x / xp (exit minute / price once closed), p / pe (the price / the entry on the stop-to-target track), board (it rang on the
  //   Alarms board: then rr, sh, risk, gate, odds, past), failed (the minute a pattern failed), pts (a pattern's points)}.
  // A plan: {id, kind 'wait', name, long, dir above|below, level, what, stop, stopNote, tgt, tgtNote, tl, rr, ok, armed, need, since}.
  //   Every number in a plan is known at the clock: yesterday's levels, the day's extreme so far, a pattern's levels (fixed when
  //   it formed). rr is measured from the line itself, so for a fade (the close lands beyond the line) it is the best case.
  // Order: open trades, the plans (Inside open, PDH fade, PDL fade, patterns newest first), closed trades. Among trades the alarms
  // that rang on the board come first, then pattern triggers that did not; newest first in each.
  function tickets(S, sn, E, io) {
    const k = sn.k, open = [], done = [], plans = [], forming = [];
    const put = (t, tr) => { (tr.state === 'open' ? open : done).push(Object.assign(t, { kind: 'trade', state: tr.state, g: tr.g, x: tr.x, xp: tr.state === 'open' ? null : tr.last, p: tr.p, pe: tr.pe })); };
    E.rows.forEach(r => {
      if (r.m > k || r.col === 'pdh_brk' || r.col === 'pdl_brk' || r.stop == null || r.tgt == null) return;
      const p = r.col === 'pat' ? E.pats.find(v => v.row === r) : null, q = p ? patState(p, k) : null;
      const name = p ? (KIND[p.kind] || p.kind) : r.col === 'pat' ? (KIND[r.setup] || r.setup) : r.col.indexOf('io_') === 0 ? 'Inside open' + (r.star ? ' ★' : '') : r.setup;
      put({ id: r.ref, ref: r.ref, name, long: r.long, m: r.m, entry: r.entry, stop: r.stop, tgt: r.tgt, tl: r.col === 'pat' ? 'T1' : 'target', board: true, short: p ? SHORT[p.kind] || null : null,
        rr: r.rr, sh: r.sh, risk: r.risk, gate: r.gate, odds: r.odds, past: r.past, failed: q && q.s === 'failed' ? q.m : null, pts: p ? p.pts : null }, trade(r, k, sn.px));
    });
    if (k < io.fire && ioCell(S, sn, E, io).forming) {
      const long = sn.px >= sn.vwap, stop = long ? sn.lo : sn.hi, tgt = long ? S.ph : S.pl, risk = Math.abs(sn.px - stop);
      plans.push({ id: 'w:io', kind: 'wait', name: 'Inside open', long, dir: null, level: null, what: null, stop, stopNote: `${long ? 'low' : 'high'} so far`,
        tgt, tgtNote: long ? 'PDH' : 'PDL', tl: 'target', rr: risk > 0 ? Math.abs(tgt - sn.px) / risk : null, ok: true, armed: true, need: null, since: 0 });
    }
    const c5 = k >= 5 ? S.c[Math.floor(Math.min(k, END) / 5) * 5 - 1] : null;                 // the close of the last complete 5-minute bar
    [true, false].forEach(up => {
      const c = fadeCell(S, sn, E, up); if (!c.watch) return;
      const L = up ? S.ph : S.pl, far = up ? sn.hi : sn.lo, risk = Math.abs(far - L), nm = up ? 'PDH' : 'PDL';
      plans.push({ id: up ? 'w:pdhf' : 'w:pdlf', kind: 'wait', name: nm + ' fade', long: !up, dir: up ? 'below' : 'above', level: L, what: nm,
        stop: far, stopNote: `day ${up ? 'high' : 'low'} so far`, tgt: S.pc, tgtNote: 'previous close', tl: 'target', rr: risk > 0 ? Math.abs(L - S.pc) / risk : null,
        ok: c.ok, armed: c5 != null && (up ? c5 >= L : c5 <= L), need: c.ok ? null : `needs a run of more than ${c.need.toFixed(1)} % past ${nm} first: ${c.run.toFixed(2)} % so far`, since: c.note.m });
    });
    E.pats.forEach(p => {
      const q = patState(p, k); if (!q || q.s === 'gone') return;
      const long = p.side === 'long', name = KIND[p.kind] || p.kind, short = SHORT[p.kind] || null, T = p.t1 != null ? p.t1 : p.t2;
      if (q.s === 'forming' || q.s === 'retest') {
        if (p.neck == null || p.stop == null || T == null) return;
        const risk = Math.abs(p.neck - p.stop);
        forming.push({ id: 'w:p:' + p.id, kind: 'wait', name, short, long, dir: long ? 'above' : 'below', level: p.neck, what: 'neckline', stop: p.stop, stopNote: null, tgt: T, tgtNote: null, tl: 'T1',
          rr: risk > 0 ? Math.abs(T - p.neck) / risk : null, ok: true, armed: true, need: null, since: p.f, retest: q.s === 'retest', pts: p.pts });
        return;
      }
      if (p.row || !p.res || p.t == null || p.t > k) return;                                  // it rang: the board row above is its ticket
      put({ id: 'p:' + p.id, ref: null, name, short, long, m: p.t, entry: p.entry, stop: p.stop, tgt: T, tl: 'T1', board: false, failed: q.s === 'failed' ? q.m : null, pts: p.pts }, trade(patTrade(p), k, sn.px));
    });
    const newest = (a, b) => (b.board ? 1 : 0) - (a.board ? 1 : 0) || b.m - a.m;                // an alarm that rang before a pattern trigger that did not
    return open.sort(newest).concat(plans, forming.sort((a, b) => b.since - a.since), done.sort(newest));
  }

  // The price axis of a chart: every tag clear of its neighbours, in price order, inside [minY, maxY]. The tag marked `pin`
  // (the live price) stays at its own level and the others move around it; only a crowd at an edge of the pane moves it.
  // A tag is {y, h (its height, 12 when left out), pin}; the answer is the tags from the top down, each with its place `ty`.
  function axis(tags, minY, maxY) {
    const a = tags.slice().sort((p, q) => p.y - q.y), n = a.length, gap = (p, q) => ((p.h || 12) + (q.h || 12)) / 2 + 1;
    if (!n) return a;
    let i0 = a.findIndex(g => g.pin); if (i0 < 0) i0 = 0;
    a[i0].ty = Math.max(minY, Math.min(maxY, a[i0].y));
    for (let i = i0 - 1; i >= 0; i--) a[i].ty = Math.min(a[i].y, a[i + 1].ty - gap(a[i], a[i + 1]));
    for (let i = i0 + 1; i < n; i++) a[i].ty = Math.max(a[i].y, a[i - 1].ty + gap(a[i - 1], a[i]));
    if (a[0].ty < minY) { a[0].ty = minY; for (let i = 1; i < n; i++) a[i].ty = Math.max(a[i].ty, a[i - 1].ty + gap(a[i - 1], a[i])); }
    if (a[n - 1].ty > maxY) { a[n - 1].ty = maxY; for (let i = n - 2; i >= 0; i--) a[i].ty = Math.min(a[i].ty, a[i + 1].ty - gap(a[i], a[i + 1])); }
    return a;
  }

  // The day in candles of `tf` minutes from 09:15, up to the clock (5 = the chart's own bars). The forming minute moves
  // the last candle; volume counts complete minutes only.
  function barsTf(S, sn, tf) {
    const k = sn.k, out = [], last = Math.min(k, END - 1);
    for (let j = 0; j * tf <= last; j++) {
      const a = j * tf; let hi = -Infinity, lo = Infinity, c = S.o[a], v = 0, n = 0;
      for (let i = a; i < a + tf && i < END; i++) {
        if (i < k) { hi = Math.max(hi, S.h[i]); lo = Math.min(lo, S.l[i]); c = S.c[i]; v += S.v[i] || 0; n++; }
        else if (i === k) { hi = Math.max(hi, S.o[i], sn.px); lo = Math.min(lo, S.o[i], sn.px); c = sn.px; n++; }
      }
      if (n) out.push({ j, o: S.o[a], h: hi, l: lo, c, v });
    }
    return out;
  }
  const bars5 = (S, sn) => barsTf(S, sn, 5);

  // ---------- candle sizes: the chart in 5-, 15- or 75-minute candles ----------
  // 5 = the day alone, as the chart always was. A bigger candle says little about one day (25 or 5 candles), so its chart
  // also shows stored sessions before the day: up to TF_DAYS of them, fewer on a narrow chart (a candle keeps SLOT_MIN px;
  // the session before the day is there however narrow the chart).
  const TFS = [5, 15, 75], TF_DAYS = { 5: 0, 15: 4, 75: 19 }, SLOT_MIN = 3.6;
  const tfOf = v => (TFS.includes(+v) ? +v : 5);
  // The minutes of the day the chart gives room to: the 5-minute chart's rule (two hours at least, 25 minutes ahead of the
  // clock), and never less than the candle that is forming needs.
  const tfSpan = (tf, k) => Math.min(END, Math.max(120, k + 25, (Math.floor(Math.min(k, END - 1) / tf) + 1) * tf));
  // Earlier sessions on a chart `pw` px wide when `have` are stored.
  function tfFit(tf, pw, have) {
    const cap = Math.min(TF_DAYS[tf] || 0, have || 0); if (!cap) return 0;
    return Math.max(1, Math.min(cap, Math.floor(pw / (SLOT_MIN * END / tf)) - 1));
  }
  // The time axis with `ns` earlier sessions left of the day. A minute counts from the day's 09:15, so an earlier session
  // has negative minutes (END a session, the gap of the night left out). X = where a minute is; at = the candle under
  // an x: {s: the earlier session, 0 the oldest shown, or null for the day; j: the candle in it}.
  function tfAxis(tf, ns, span, pL, pw) {
    const off = ns * END, total = off + span;
    return { off, total, X: m => pL + (off + m) / total * pw,
      at: x => { const m = (x - pL) / pw * total - off; if (m >= 0) return { s: null, j: Math.floor(m / tf) };
        const q = m + off, s = Math.floor(q / END); return { s, j: Math.floor((q - s * END) / tf) }; } };
  }
  // The server's slots ([open, high, low, close, volume] or null, session after session, oldest first) as the candles of
  // the newest `ns` sessions, with the range and the biggest volume they add to the chart.
  function histBars(slots, tf, ns) {
    const n = END / tf, out = { bars: [], lo: Infinity, hi: -Infinity, vmax: 0 }; if (!slots || !ns) return out;
    const first = slots.length - ns * n;
    for (let i = Math.max(0, first); i < slots.length; i++) {
      const q = slots[i]; if (!q) continue;
      const r = i - first, s = Math.floor(r / n), j = r - s * n;
      out.bars.push({ m0: (s - ns) * END + j * tf, s, j, o: q[0], h: q[1], l: q[2], c: q[3], v: q[4] || 0 });
      out.lo = Math.min(out.lo, q[2]); out.hi = Math.max(out.hi, q[1]); out.vmax = Math.max(out.vmax, q[4] || 0);
    }
    return out;
  }
  // A date under every `n`-th session, so two labels `tw` px wide never meet on sessions `sw` px wide.
  const labelEvery = (sw, tw) => Math.max(1, Math.ceil((tw + 10) / sw));
  // The chart's top line beside the candle-size buttons. `segs`: what could be said, in reading order, each {id, w: its
  // width in px, rank}; `room`: the px there are, two of them `gap` apart. The ids that stay: the highest rank first, and
  // each one after it only when it still fits, so a short one keeps its place when a longer, more needed one had to go.
  function topFit(segs, room, gap = 10) {
    const keep = new Set(); let used = 0;
    segs.slice().sort((a, b) => b.rank - a.rank).forEach(g => { const add = g.w + (keep.size ? gap : 0); if (used + add <= room) { keep.add(g.id); used += add; } });
    return keep;
  }

  // ---- the day's story of one stock, every line with its minute; the page shows the lines up to the clock ----
  function story(S, E, flat) {
    const out = [], add = (m, cls, text) => out.push({ m, cls, text });
    const lv = r => `stop ${fmt(r.stop)} · target ${fmt(r.tgt)}`;
    E.rows.forEach(r => {
      if (r.col === 'pat') return;
      const buy = r.long ? 'BUY' : 'SELL', c = r.long ? 'bull' : 'bear';
      if (r.col === 'pdh_brk') add(r.m, 'mut', `5-minute close above PDH ${fmt(S.ph)} · watching for the fade`);
      else if (r.col === 'pdl_brk') add(r.m, 'mut', `5-minute close below PDL ${fmt(S.pl)} · watching for the fade`);
      else {
        const nm = r.col.indexOf('io_') === 0 ? `Inside open${r.star ? ' ★' : ''}` : r.setup;
        add(r.m, c, `${nm} · ${buy} at ${fmt(r.entry)} · ${lv(r)}`);
        if (r.hit && r.x != null) { const xp = r.xp != null ? r.xp : r.hit === 'target' ? r.tgt : r.hit === 'stop' ? r.stop : null, g = xp == null ? null : (r.long ? xp / r.entry - 1 : 1 - xp / r.entry) * 100;
          add(r.x, r.hit === 'target' ? 'bull' : r.hit === 'stop' ? 'bear' : 'mut', `${nm}: ${r.hit === 'target' ? 'target reached' : r.hit === 'stop' ? 'stopped' : 'closed flat'} at ${fmt(xp)} (${sg(g)})`); }
      }
    });
    E.pats.forEach(p => {
      const nm = KIND[p.kind] || p.kind, long = p.side === 'long', c = long ? 'bull' : 'bear';
      if (p.t == null || p.t > p.f) add(p.f, 'am', `${nm} forming · needs a 5-minute close ${long ? 'above' : 'below'} ${fmt(p.neck)}`);
      if (p.t != null) add(p.t, c, `${nm} triggered · ${long ? 'BUY' : 'SELL'} at ${fmt(p.entry)} · stop ${fmt(p.stop)} · T1 ${fmt(p.t1 != null ? p.t1 : p.t2)}`);
      if (p.res && p.res.hit !== 'none') add(p.res.x, p.res.hit === 'target' ? 'bull' : 'bear', `${nm}: ${p.res.hit === 'target' ? 'T1 reached' : 'stopped'} at ${fmt(p.res.xp)}`);
      const gone = p.st.find(e => e[1] === 'gone'); if (gone && p.t == null) add(gone[0], 'mut', `${nm} dropped · it never triggered`);
    });
    const e = S.ev;
    if (e.u1 >= 0) add(e.u1 + 1, 'am', `Made its usual rise: ${S.U.toFixed(2)} % up from the day's low`);
    if (e.u2 >= 0) add(e.u2 + 1, 'am', `Twice its usual rise: ${(2 * S.U).toFixed(2)} % up from the day's low`);
    if (e.d1 >= 0) add(e.d1 + 1, 'am', `Made its usual fall: ${S.F.toFixed(2)} % down from the day's high`);
    if (e.d2 >= 0) add(e.d2 + 1, 'am', `Twice its usual fall: ${(2 * S.F).toFixed(2)} % down from the day's high`);
    return out.map((x, i) => Object.assign(x, { i })).sort((a, b) => a.m - b.m || a.i - b.i);
  }

  // One line of a stock's own record with a system over its 20 sessions before: h = [n, target, stop, flat] or, for a break, [days, faded].
  function record(h, brk) {
    if (brk) return !h || !h[0] ? 'no 5-minute close through it in its last 20 sessions' : `a 5-minute close through it on ${h[0]} of its last 20 sessions, a fade alarm the same day on ${h[1]}`;
    if (!h || !h[0]) return 'no alarm in its last 20 sessions';
    return `${h[0]} ${h[0] === 1 ? 'alarm' : 'alarms'} in its last 20 sessions: ${h[1]} target, ${h[2]} stopped, ${h[3]} flat`;
  }

  // The words under the price.
  function words(S, sn) {
    const w = [sn.px >= sn.vwap ? 'above VWAP' : 'below VWAP', sn.px > S.ph ? 'above PDH' : sn.px < S.pl ? 'below PDL' : 'inside yesterday\'s range'];
    if (S.U && sn.ru >= 1) w.push(`${mult(sn.ru)} its usual rise`); if (S.F && sn.rd >= 1) w.push(`${mult(sn.rd)} its usual fall`);
    return w;
  }

  // The level ladder at the clock, highest first.
  function ladder(S, sn) {
    const L = [[S.ph, 'PDH', 'bull'], [S.pl, 'PDL', 'bear'], [S.pc, 'Prev close', 'mut'], [S.mid, 'PD mid', 'mut'], [sn.vwap, 'VWAP', 'vw'],
      [sn.hi, 'Day high', 'mut'], [sn.lo, 'Day low', 'mut'], [sn.px, 'NOW', 'now']];
    if (sn.uh != null) L.push([sn.uh, 'Usual high', 'am']); if (sn.ul != null) L.push([sn.ul, 'Usual low', 'am']);
    return L.sort((a, b) => b[0] - a[0]).map(r => ({ px: r[0], label: r[1], cls: r[2], dist: (r[0] / sn.px - 1) * 100 }));
  }

  // ---- the page on the site: a running session, the sessions, the search box, the saved list ----
  // Where the clock may go: a running session ends at the close of its last stored minute, a settled one at the close.
  const edge = d => (d && d.live) ? Math.max(0, Math.min(END, (d.last == null ? -1 : d.last) + 1)) : END;
  // A running session that stopped moving must not read Live: null while it is fresh, else the minute its last candle
  // closed. Stale = two polls failed in a row (`fails`), or the last stored candle closed over STALE_MIN minutes before
  // the wall clock (the feed or the server stopped). nowMs = Date.now(); the clock is read in IST whatever the browser's zone.
  const STALE_MIN = 3, STALE_FAILS = 2;
  function stale(d, nowMs, fails) {
    if (!d || !d.live || d.last == null) return null;
    const x = new Date(nowMs + 330 * 60000), m = x.getUTCHours() * 60 + x.getUTCMinutes() + x.getUTCSeconds() / 60 - OPEN;
    return fails >= STALE_FAILS || Math.min(m, END) - (d.last + 1) > STALE_MIN ? hhmm(d.last + 1) : null;
  }
  // The Inside open list is decided by the engine about twenty seconds after 09:20 and read here at the next poll: on a
  // running session a stock without its alarm is "deciding" until the 09:20 candle itself is stored (about 09:21).
  const ioWait = d => !!(d && d.live && edge(d) < d.fire + 1);

  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // '2026-12-11' as the site labels a session: Fri 11 Dec (with the year when asked).
  function dayLabel(iso, year) {
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(iso || '')); if (!m) return String(iso == null ? '' : iso);
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return `${WD[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}${year ? ' ' + d.getUTCFullYear() : ''}`;
  }

  // Search by NSE symbol or sector over universe = [[symbol, sector], ...]: the symbols that start with the text, then
  // the ones that hold it (or that the text starts with, for a name typed past its symbol), then, from three letters,
  // the stocks of a sector that holds it. Eight at most.
  const norm = s => String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9&-]/g, '');
  function search(universe, text) {
    const q = norm(text), a = [], b = [], c = []; if (!q) return [];
    for (const u of universe || []) { const s = u[0], n = norm(s);
      if (s.startsWith(q)) a.push(s); else if (n.includes(q) || (q.length >= 4 && n && q.startsWith(n))) b.push(s); else if (q.length >= 3 && norm(u[1]).includes(q)) c.push(s); }
    return a.concat(b, c).slice(0, 8);
  }
  // Nothing typed: the stocks of the latest alarms up to minute k. recent = [[minute, symbol], ...], oldest first.
  function latest(recent, k, n) {
    const out = [], seen = new Set();
    for (let i = (recent || []).length - 1; i >= 0 && out.length < n; i--) { const m = recent[i][0], s = recent[i][1]; if (m <= k && !seen.has(s)) { seen.add(s); out.push(s); } }
    return out;
  }

  // The saved list after one change, as the server applies it (api/watchlist.apply_op): the page shows the change at once
  // and sends it. op = {op: add|remove|show|hide, s} or {op: all, on}. The list handed in is left alone.
  const LIST_MAX = 60;
  function listOp(items, op) {
    const cur = (items || []).map(i => ({ s: i.s, on: !!i.on })), s = op && op.s;
    if (!op) return cur;
    if (op.op === 'all') return cur.map(i => ({ s: i.s, on: !!op.on }));
    if (op.op === 'remove') return cur.filter(i => i.s !== s);
    if (op.op !== 'add' && op.op !== 'show' && op.op !== 'hide') return cur;
    const at = cur.find(i => i.s === s);
    if (at) { at.on = op.op !== 'hide'; return cur; }
    return op.op === 'add' && s && cur.length < LIST_MAX ? [{ s, on: true }].concat(cur) : cur;
  }
  // The list a browser starts with when none was ever saved: the stocks of the old Watch tab when this browser kept some
  // (localStorage 'watch', a JSON array of symbols), else five shown and two more saved.
  const FIRST = [['M&M', 1], ['FORCEMOT', 1], ['ASIANPAINT', 1], ['MUTHOOTFIN', 1], ['AMBER', 1], ['TCS', 0], ['EICHERMOT', 0]];
  function seed(raw) {
    let out = [];
    try { const v = JSON.parse(raw || 'null'); if (Array.isArray(v)) v.forEach(x => { const s = typeof x === 'string' ? x.trim().toUpperCase() : ''; if (s && out.length < LIST_MAX && !out.some(o => o.s === s)) out.push({ s, on: true }); }); } catch (e) { out = []; }
    return out.length ? out : FIRST.map(x => ({ s: x[0], on: !!x[1] }));
  }

  // What a block prints about a board row beyond the moving price. On a running session the size, the gate and the replay
  // odds arrive about a minute after the alarm and the result when it settles: the block is drawn again when this moves.
  const rowSig = r => r ? [r.px, r.entry, r.stop, r.tgt, r.rr, r.sh, r.risk, r.gate, (r.odds || []).join('/'), (r.past || []).join(''), r.hit, r.x, r.xp].join('|') : '';

  // A pattern's score and record as of the state it is in (p.by[state] = {score, conf, n, own}): once triggered the record
  // is this kind's at this score, while it forms the kind's whole record.
  function patNote(p, state) {
    const b = p && p.by && p.by[state]; if (!b || b.score == null) return '';
    return `score ${b.score}` + (b.conf != null && b.n ? ` · this kind${b.own ? ' at this score' : ''} reached T1 on ${(+b.conf).toFixed(0)} % of ${fmt(b.n, 0)} past triggers` : '');
  }

  root.ScanWL = { END, OPEN, hhmm, mins, fmt, sg, mult, esc, KIND, SHORT, COLS, DONE, digits, prep, within, at, oiLabel, merge, board, trade, asTrade, patResult, patTrade,
    patRow, patState, tradeCell, lineCell, fadeCell, ioCell, patCell, usualCell, cells, others, tickets, bars5, barsTf, TFS, TF_DAYS, tfOf, tfSpan, tfFit, tfAxis, histBars, labelEvery, topFit, axis, story, record, words, ladder,
    edge, stale, ioWait, dayLabel, norm, search, latest, LIST_MAX, listOp, seed, rowSig, patNote };
})(typeof globalThis !== 'undefined' ? globalThis : this);
