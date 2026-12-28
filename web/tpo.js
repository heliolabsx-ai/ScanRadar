/* TPO (time-price-opportunity) profile and volume profile of one session: pure functions (tested in node). Rendering lives
   in index.html. The session is cut into 30-minute periods from 09:15 (A, B, C ... M); a period prints one TPO in every
   price row between its low and its high. Point of control = the row with the most TPOs; value area = the rows around it
   that hold 70 % of them. The volume profile fills the same rows with traded volume. Prices are counted in paise, so a
   price on a row boundary lands in its own row. */
(function (root) {
  const MIN0 = 9 * 60 + 15, PERIOD = 30, VA = 0.7, IB_PERIODS = 2, TARGET = 0.0007, ROW0 = 5, SMALL = [1, 2, 5], LADDER = [10, 20, 25, 50];
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const minOf = ts => { const m = /[T ](\d\d):(\d\d)/.exec(String(ts || '')); return m ? (+m[1]) * 60 + (+m[2]) - MIN0 : -1; };
  const paise = p => Math.round(p * 100);

  // The row height in rupees for a price: about 0.07 % of it, on the ladder 1 / 2 / 2.5 / 5, never under one paisa (a stock
  // under 250 rupees trades in steps of one paisa) and always a whole number of paise (so 1, 2 or 5 paise under ten).
  // A day that moves 2 % is then 20 to 40 rows, whatever the stock costs. Without a price: 5 paise.
  function rowSize(price) {
    const want = +price * TARGET * 100;
    if (!(want > 0)) return ROW0 / 100;
    const off = c => Math.abs(Math.log(c / want));
    let best = SMALL[0];
    SMALL.forEach(c => { if (off(c) < off(best)) best = c; });
    for (let k = 1; LADDER[0] * k <= want * 3; k *= 10) LADDER.forEach(s => { if (off(s * k) < off(best)) best = s * k; });
    return best / 100;
  }

  const periodOf = (m, period) => Math.floor(m / (period || PERIOD));
  const letter = j => LETTERS[((j % LETTERS.length) + LETTERS.length) % LETTERS.length];

  // The bars of a session that count: from the bell on, with a high and a low.
  function collect(mins) {
    const bars = [];
    (mins || []).forEach(b => { const m = b.m != null ? b.m : minOf(b.ts); if (m >= 0 && b.h != null && b.l != null) bars.push({ m, b }); });
    return bars;
  }

  // The heaviest row by `key` (of equal rows the one nearer the middle of the range, then the lower) and the value area around
  // it: grown two rows at a time towards the heavier side (the upper one when equal) until it holds `share` of `total`; empty
  // rows at its edges are cut off. Marks the rows (va) and returns the row, the area's first and last row index and its sum.
  function area(rows, key, total, share) {
    const mid = (rows[0].i + rows[rows.length - 1].i) / 2, top = rows.length - 1;
    let poc = null;
    rows.forEach(r => { if (r[key] && (!poc || r[key] > poc[key] || (r[key] === poc[key] && Math.abs(r.i - mid) < Math.abs(poc.i - mid)))) poc = r; });
    if (!poc) return null;
    const sum = (from, to) => { let s = 0; for (let k = from; k <= to; k++) s += rows[k][key]; return s; };
    let a = poc.i - rows[0].i, z = a, n = poc[key];
    while (n < total * share && (a > 0 || z < top)) {
      const u = Math.min(top, z + 2), d = Math.max(0, a - 2), up = z < top ? sum(z + 1, u) : -1, dn = a > 0 ? sum(d, a - 1) : -1;
      if (up >= dn) { n += up; z = u; } else { n += dn; a = d; }
    }
    while (!rows[z][key]) z--;
    while (!rows[a][key]) a++;
    for (let k = a; k <= z; k++) rows[k].va = true;
    return { poc, a, z, n };
  }

  // One session's 1-minute bars (m = minutes since 09:15, or ts) → its profile, or null without a bar.
  // rows: lowest first, every row between the day's low and high: p (the row's lower edge), n TPOs, s their letters, ps their
  // periods, va (inside the value area). poc is the middle of the longest row (of equal rows the one nearer the middle of the
  // range, then the lower); val / vah are the lower and the upper edge of the value area, grown from the point of control two
  // rows at a time towards the heavier side (the upper one when equal) until it holds 70 % of the TPOs.
  // ib = the first hour's high and low (periods A and B), done once C has begun; null when no bar of the first hour is
  // stored. from = the minute (since 09:15) at which the stored bars begin.
  function profile(mins, opts) {
    opts = opts || {};
    const period = opts.period || PERIOD, share = opts.va || VA, bars = collect(mins);
    if (!bars.length) return null;
    const first = bars[0].b, last = bars[bars.length - 1].b, open = first.o != null ? first.o : first.l;
    const row = opts.row || rowSize(open), R = paise(row), idx = p => Math.floor(paise(p) / R);
    const lo = [], hi = [];
    let ibh = null, ibl = null, H = -Infinity, L = Infinity, maxM = 0, minM = Infinity;
    bars.forEach(({ m, b }) => {
      const j = periodOf(m, period), a = idx(b.l), z = idx(b.h);
      lo[j] = lo[j] == null ? a : Math.min(lo[j], a); hi[j] = hi[j] == null ? z : Math.max(hi[j], z);
      if (j < IB_PERIODS) { ibh = ibh == null ? b.h : Math.max(ibh, b.h); ibl = ibl == null ? b.l : Math.min(ibl, b.l); }
      H = Math.max(H, b.h); L = Math.min(L, b.l); maxM = Math.max(maxM, m); minM = Math.min(minM, m);
    });
    let i0 = Infinity, i1 = -Infinity;
    lo.forEach((a, j) => { i0 = Math.min(i0, a); i1 = Math.max(i1, hi[j]); });
    const rows = [];
    for (let i = i0; i <= i1; i++) rows.push({ i, p: i * R / 100, n: 0, s: '', ps: [], va: false });
    lo.forEach((a, j) => { for (let i = a; i <= hi[j]; i++) { const r = rows[i - i0]; r.n++; r.s += letter(j); r.ps.push(j); } });
    let total = 0;
    rows.forEach(r => { total += r.n; });
    const { poc, a, z, n } = area(rows, 'n', total, share);
    return { row, period, rows, total, periods: lo.length, pocRow: poc, poc: (poc.i * R + R / 2) / 100, val: rows[a].p, vah: (rows[z].i + 1) * R / 100, vaN: n,
      ib: ibh == null ? null : { h: ibh, l: ibl, done: maxM >= IB_PERIODS * period }, open, hi: H, lo: L, last: last.c != null ? last.c : last.h, from: minM };
  }

  // The same session as volume at each price: the rows of the letters (the same row height, from the first price), each
  // minute's volume spread evenly over the rows that minute touched (the feed gives no finer split). poc = the middle of the
  // row with the most volume, val / vah = the edges of the rows around it that hold 70 % of the volume. null without volume.
  // Each row also carries d, its share of the buying minus selling volume (a minute's split spread like its volume): delta =
  // the session's total, null when no minute has a split stored (a backfilled day); dTop = the largest |d| of a row.
  function volume(mins, opts) {
    opts = opts || {};
    const bars = collect(mins);
    if (!bars.length) return null;
    const first = bars[0].b, open = first.o != null ? first.o : first.l;
    const row = opts.row || rowSize(open), R = paise(row), idx = p => Math.floor(paise(p) / R);
    let i0 = Infinity, i1 = -Infinity, total = 0, delta = null, dTop = 0;
    bars.forEach(({ b }) => { i0 = Math.min(i0, idx(b.l)); i1 = Math.max(i1, idx(b.h)); total += b.v > 0 ? b.v : 0; });
    if (!(total > 0)) return null;
    const rows = [];
    for (let i = i0; i <= i1; i++) rows.push({ i, p: i * R / 100, v: 0, d: 0, va: false });
    bars.forEach(({ b }) => {
      const a = idx(b.l), z = idx(b.h), k = z - a + 1;
      if (b.v > 0) for (let i = a; i <= z; i++) rows[i - i0].v += b.v / k;
      if (b.d) { delta = (delta || 0) + b.d; for (let i = a; i <= z; i++) rows[i - i0].d += b.d / k; }
    });
    rows.forEach(r => { dTop = Math.max(dTop, Math.abs(r.d)); });
    const { poc, a, z, n } = area(rows, 'v', total, opts.va || VA);
    return { row, rows, total, pocRow: poc, poc: (poc.i * R + R / 2) / 100, val: rows[a].p, vah: (rows[z].i + 1) * R / 100, vaV: n, delta, dTop };
  }

  // The two ends of a profile. poor = two or more letters in the end row: the high (or the low) was met in more than one half
  // hour and left without a tail. tail = how many rows at that end hold one letter only (0 at a poor end). px = the day's
  // high / low so far. While one half hour is all there is, nothing has turned the price away yet: no tail at either end.
  // In a profile without a single row of two letters each end's tail is its own half hour's rows, not the whole profile.
  function ends(P) {
    if (!P || !P.rows.length) return null;
    const j0 = P.rows[0].ps[0], many = P.rows.some(r => r.n > 1 || r.ps[0] !== j0), all1 = P.rows.every(r => r.n === 1);
    const side = (rows, px) => { let tail = 0; while (many && tail < rows.length && rows[tail].n === 1 && (!all1 || rows[tail].ps[0] === rows[0].ps[0])) tail++; return { px, poor: rows[0].n >= 2, n: rows[0].n, tail }; };
    return { high: side(P.rows.slice().reverse(), P.hi), low: side(P.rows, P.lo) };
  }

  // Where a price is against a value area: 'above', 'inside' (its edges included) or 'below'.
  function where(px, val, vah) { return px == null || val == null || vah == null ? null : px > vah ? 'above' : px < val ? 'below' : 'inside'; }

  // The half hours of a session one by one, in order, only those with a bar: j, its letter s, high h and low l, open o and
  // close c, volume v, buying minus selling volume d (null in every half hour when the session has no split stored), and its
  // rows a..z on the grid of the letters (the same row height, from the first price).
  function periods(mins, opts) {
    opts = opts || {};
    const period = opts.period || PERIOD, bars = collect(mins);
    if (!bars.length) return [];
    const first = bars[0].b, open = first.o != null ? first.o : first.l;
    const R = paise(opts.row || rowSize(open)), idx = p => Math.floor(paise(p) / R), by = {};
    let split = false;
    bars.forEach(({ m, b }) => {
      const j = periodOf(m, period), q = by[j] || (by[j] = { j, s: letter(j), h: b.h, l: b.l, o: b.o != null ? b.o : b.l, c: null, v: 0, d: 0 });
      q.h = Math.max(q.h, b.h); q.l = Math.min(q.l, b.l); q.c = b.c != null ? b.c : b.h; q.v += b.v > 0 ? b.v : 0;
      if (b.d) { q.d += b.d; split = true; }
    });
    return Object.keys(by).map(Number).sort((x, y) => x - y).map(j => { const q = by[j]; q.a = idx(q.l); q.z = idx(q.h); if (!split) q.d = null; return q; });
  }

  // Single prints: runs of `min` or more rows that hold one letter only and touch neither end of the profile (a run at an end
  // is that end's tail). lo = the lower edge of the run's lowest row, hi = the upper edge of its highest, s = its letters.
  function singles(P, min) {
    if (!P || !P.rows.length) return [];
    const need = min || 2, rows = P.rows, out = [];
    for (let k = 0; k < rows.length; k++) {
      if (rows[k].n !== 1) continue;
      let e = k; while (e + 1 < rows.length && rows[e + 1].n === 1) e++;
      if (k > 0 && e < rows.length - 1 && e - k + 1 >= need) { let s = ''; for (let i = k; i <= e; i++) if (!s.includes(rows[i].s)) s += rows[i].s; out.push({ lo: rows[k].p, hi: paise(rows[e].p + P.row) / 100, rows: e - k + 1, s }); }
      k = e;
    }
    return out;
  }

  // Counts of a profile. above / below = the letters above and below the row of the point of control. rf = the rotation
  // factor: for every half hour after the first, +1 for a higher high than the half hour before and -1 for a lower one, the
  // same for its low. ib = the first hour's range; once the first hour is over, extUp / extDn = how far the day went above its
  // high and below its low (0 = not at all) and upBy / dnBy = the letters of the half hours that made a new high or a new low
  // out there. Before that they are null and ''. range = the day's high minus its low.
  function stats(P, per) {
    if (!P || !P.rows.length) return null;
    let above = 0, below = 0, rf = 0, upBy = '', dnBy = '';
    P.rows.forEach(r => { if (r.i > P.pocRow.i) above += r.n; else if (r.i < P.pocRow.i) below += r.n; });
    (per || []).forEach((q, k) => { if (!k) return; const b = per[k - 1]; rf += Math.sign(q.h - b.h) + Math.sign(q.l - b.l); });
    const sub = (x, y) => (paise(x) - paise(y)) / 100, ib = P.ib ? sub(P.ib.h, P.ib.l) : null, done = !!(P.ib && P.ib.done);
    if (done) { let H = P.ib.h, L = P.ib.l; (per || []).forEach(q => { if (q.j < IB_PERIODS) return; if (q.h > H) { H = q.h; upBy += q.s; } if (q.l < L) { L = q.l; dnBy += q.s; } }); }
    return { above, below, rf, ib, range: sub(P.hi, P.lo), extUp: done ? Math.max(0, sub(P.hi, P.ib.h)) : null, extDn: done ? Math.max(0, sub(P.ib.l, P.lo)) : null, upBy, dnBy };
  }

  // The kind of day so far, by the first-hour rule (null until the first hour is over). An extension counts from `minExt`
  // beyond the first hour: one full row of the profile unless given (the chart gives the usual row, so that rows drawn two
  // or five times as tall change nothing). None = 'normal' (the first hour holds the day's range). One side: 'trend' when the day went beyond
  // by the first hour's whole range or more and the last price is still in that third of the day's range, else 'variation'
  // (a normal variation). Both sides: 'neutral', or 'neutral-extreme' when the last price is in the top or the bottom quarter.
  function dayType(P, st, minExt) {
    if (!P || !st || st.extUp == null) return null;
    const min = minExt || P.row, up = st.extUp >= min, dn = st.extDn >= min, at = st.range > 0 ? (P.last - P.lo) / st.range : 0.5;
    if (up && dn) return at >= 0.75 ? { type: 'neutral-extreme', dir: 'up' } : at <= 0.25 ? { type: 'neutral-extreme', dir: 'down' } : { type: 'neutral', dir: null };
    if (!up && !dn) return { type: 'normal', dir: null };
    const far = (up ? st.extUp : st.extDn) >= st.ib && (up ? at >= 2 / 3 : at <= 1 / 3);
    return { type: far ? 'trend' : 'variation', dir: up ? 'up' : 'down' };
  }
  function typeLabel(t) {
    if (!t) return '';
    const arrow = t.dir === 'up' ? ' ↑' : t.dir === 'down' ? ' ↓' : '';
    return t.type === 'variation' ? 'normal variation' + arrow : t.type === 'trend' ? 'trend' + arrow : t.type === 'neutral-extreme' ? 'neutral, ending ' + (t.dir === 'up' ? 'high' : 'low') : t.type;
  }

  // A value area against the one before it: 'higher' / 'lower' (no overlap), 'inside' (within it), 'outside' (wider on both
  // sides), 'overlap-higher' / 'overlap-lower' (overlapping, its top above / not above the old top), 'unchanged'.
  function migration(P, Q) {
    if (!P || !Q || P.val == null || Q.val == null) return null;
    if (P.val === Q.val && P.vah === Q.vah) return 'unchanged';
    if (P.val >= Q.vah) return 'higher';
    if (P.vah <= Q.val) return 'lower';
    if (P.val >= Q.val && P.vah <= Q.vah) return 'inside';
    if (P.val < Q.val && P.vah > Q.vah) return 'outside';
    return P.vah > Q.vah ? 'overlap-higher' : 'overlap-lower';
  }

  // Where a session opened against the session before (its value area val..vah and its range lo..hi). The range is looked at
  // first: the value area's edges are the edges of rows, so its lower edge can be under the low itself.
  function openWhere(open, Q) {
    if (open == null || !Q || Q.val == null) return null;
    return open > Q.hi ? 'gap-up' : open < Q.lo ? 'gap-down' : open > Q.vah ? 'above-value' : open >= Q.val ? 'in-value' : 'below-value';
  }

  // Sessions oldest first, each {poc, lo, hi, a, b} (or null for a missing one): every session but the last with the first
  // later session that traded at its point of control (by, null = still untouched). a..b = the row of the point of control
  // (its lower edge, and its upper edge, which is the next row's first price): a later session that traded anywhere in that
  // row has touched it, short of the row's middle or not. Without a and b the price `poc` itself has to be traded.
  function untouched(list) {
    const out = [];
    (list || []).forEach((s, k) => {
      if (!s || k === list.length - 1) return;
      let by = null;
      const a = paise(s.a != null ? s.a : s.poc), b = s.b != null ? paise(s.b) : null;
      for (let n = k + 1; n < list.length && by == null; n++) if (list[n] && paise(list[n].hi) >= a && (b == null ? paise(list[n].lo) <= a : paise(list[n].lo) < b)) by = n;
      out.push({ k, poc: s.poc, by });
    });
    return out;
  }

  // The session a stock's row height is taken from: the first stored session of the shown day's calendar month, never one after
  // the day (a replay looks at nothing later). A row from each day's own first price changed from one day to the next for a
  // stock near a step of the ladder (TRENT around 3,194: ₹2 on 24 Dec 2026, ₹2.5 on the 23rd and the 28th), and yesterday's
  // levels then read differently today than they did yesterday. A month, not a quarter: on 24 Dec 2026 the row of 1 October was
  // a step off for 8 stocks of 30, the row of 1 December for 2. null = no such session: the day's own first price is used.
  function anchorDay(days, day) {
    if (!day) return null;
    const m = day.slice(0, 8) + '01';
    let best = null;
    (days || []).forEach(d => { if (d >= m && d <= day && (best == null || d < best)) best = d; });
    return best;
  }

  root.ScanTPO = { profile, volume, ends, periods, singles, stats, dayType, typeLabel, migration, openWhere, untouched, rowSize, anchorDay, periodOf, letter, where, PERIOD, VA };
})(typeof globalThis !== 'undefined' ? globalThis : this);
