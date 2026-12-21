/* TPO (time-price-opportunity) profile of one session: pure functions (tested in node). Rendering lives in index.html.
   The session is cut into 30-minute periods from 09:15 (A, B, C ... M); a period prints one TPO in every price row
   between its low and its high. Point of control = the row with the most TPOs; value area = the rows around it
   that hold 70 % of them. Prices are counted in paise, so a price on a row boundary lands in its own row. */
(function (root) {
  const MIN0 = 9 * 60 + 15, PERIOD = 30, VA = 0.7, IB_PERIODS = 2, TARGET = 0.0007, TICK = 5, LADDER = [5, 10, 20, 25];
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const minOf = ts => { const m = /[T ](\d\d):(\d\d)/.exec(String(ts || '')); return m ? (+m[1]) * 60 + (+m[2]) - MIN0 : -1; };
  const paise = p => Math.round(p * 100);

  // The row height in rupees for a price: about 0.07 % of it, on the ladder 1 / 2 / 2.5 / 5, never under one tick (5 paise).
  // A day that moves 2 % is then 20 to 40 rows, whatever the stock costs.
  function rowSize(price) {
    const want = +price * TARGET * 100;
    if (!(want > TICK)) return TICK / 100;
    const off = c => Math.abs(Math.log(c / want));
    let best = TICK;
    for (let k = 1; LADDER[0] * k <= want * 3; k *= 10) LADDER.forEach(s => { if (off(s * k) < off(best)) best = s * k; });
    return best / 100;
  }

  const periodOf = (m, period) => Math.floor(m / (period || PERIOD));
  const letter = j => LETTERS[((j % LETTERS.length) + LETTERS.length) % LETTERS.length];

  // One session's 1-minute bars (m = minutes since 09:15, or ts) → its profile, or null without a bar.
  // rows: lowest first, every row between the day's low and high: p (the row's lower edge), n TPOs, s their letters, ps their
  // periods, va (inside the value area). poc is the middle of the longest row (of equal rows the one nearer the middle of the
  // range, then the lower); val / vah are the lower and the upper edge of the value area, grown from the point of control two
  // rows at a time towards the heavier side (the upper one when equal) until it holds 70 % of the TPOs.
  // ib = the first hour's high and low (periods A and B), done once C has begun.
  function profile(mins, opts) {
    opts = opts || {};
    const period = opts.period || PERIOD, share = opts.va || VA, bars = [];
    (mins || []).forEach(b => { const m = b.m != null ? b.m : minOf(b.ts); if (m >= 0 && b.h != null && b.l != null) bars.push({ m, b }); });
    if (!bars.length) return null;
    const first = bars[0].b, last = bars[bars.length - 1].b, open = first.o != null ? first.o : first.l;
    const row = opts.row || rowSize(open), R = paise(row), idx = p => Math.floor(paise(p) / R);
    const lo = [], hi = [];
    let ibh = null, ibl = null, H = -Infinity, L = Infinity, maxM = 0;
    bars.forEach(({ m, b }) => {
      const j = periodOf(m, period), a = idx(b.l), z = idx(b.h);
      lo[j] = lo[j] == null ? a : Math.min(lo[j], a); hi[j] = hi[j] == null ? z : Math.max(hi[j], z);
      if (j < IB_PERIODS) { ibh = ibh == null ? b.h : Math.max(ibh, b.h); ibl = ibl == null ? b.l : Math.min(ibl, b.l); }
      H = Math.max(H, b.h); L = Math.min(L, b.l); maxM = Math.max(maxM, m);
    });
    let i0 = Infinity, i1 = -Infinity;
    lo.forEach((a, j) => { i0 = Math.min(i0, a); i1 = Math.max(i1, hi[j]); });
    const rows = [];
    for (let i = i0; i <= i1; i++) rows.push({ i, p: i * R / 100, n: 0, s: '', ps: [], va: false });
    lo.forEach((a, j) => { for (let i = a; i <= hi[j]; i++) { const r = rows[i - i0]; r.n++; r.s += letter(j); r.ps.push(j); } });
    const mid = (i0 + i1) / 2;
    let poc = null, total = 0;
    rows.forEach(r => { total += r.n; if (r.n && (!poc || r.n > poc.n || (r.n === poc.n && Math.abs(r.i - mid) < Math.abs(poc.i - mid)))) poc = r; });
    const top = rows.length - 1, sum = (from, to) => { let s = 0; for (let k = from; k <= to; k++) s += rows[k].n; return s; };
    let a = poc.i - i0, z = a, n = poc.n;
    while (n < total * share && (a > 0 || z < top)) {
      const u = Math.min(top, z + 2), d = Math.max(0, a - 2), up = z < top ? sum(z + 1, u) : -1, dn = a > 0 ? sum(d, a - 1) : -1;
      if (up >= dn) { n += up; z = u; } else { n += dn; a = d; }
    }
    while (!rows[z].n) z--;
    while (!rows[a].n) a++;
    for (let k = a; k <= z; k++) rows[k].va = true;
    return { row, period, rows, total, periods: lo.length, pocRow: poc, poc: (poc.i * R + R / 2) / 100, val: rows[a].p, vah: (rows[z].i + 1) * R / 100, vaN: n,
      ib: ibh == null ? null : { h: ibh, l: ibl, done: maxM >= IB_PERIODS * period }, open, hi: H, lo: L, last: last.c != null ? last.c : last.h };
  }

  // Where a price is against a value area: 'above', 'inside' (its edges included) or 'below'.
  function where(px, val, vah) { return px == null || val == null || vah == null ? null : px > vah ? 'above' : px < val ? 'below' : 'inside'; }

  root.ScanTPO = { profile, rowSize, periodOf, letter, where, PERIOD, VA };
})(typeof globalThis !== 'undefined' ? globalThis : this);
