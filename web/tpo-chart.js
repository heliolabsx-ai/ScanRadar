/* The TPO profile chart: the last few sessions side by side, each as its letters with the volume and the delta at each
   price beside them; the last session can also be split into its half hours, with the delta of each half hour and the
   running total under it. build() turns stored one-minute bars into the model, fit() and layout() place it on a canvas,
   hit() and describe() say what is under the pointer, read() puts the last session into words: all pure, tested in node.
   draw() paints a 2D context and reads nothing else. Needs ScanTPO (tpo.js). */
(function (root) {
  const TP = root.ScanTPO;
  const COLS = 13, LETTER_MIN = 7.4, FS_MIN = 6.5, FS_MAX = 11, ADV = 0.6, MIN0 = 9 * 60 + 15, SESSION = 375;
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const OPEN = { 'gap-up': "above yesterday's high", 'above-value': "above yesterday's value, inside its range", 'in-value': "inside yesterday's value", 'below-value': "below yesterday's value, inside its range", 'gap-down': "below yesterday's low" };
  const MIG = { higher: 'higher, no overlap', 'overlap-higher': 'overlapping, higher', lower: 'lower, no overlap', 'overlap-lower': 'overlapping, lower', inside: "inside yesterday's", outside: "wider than yesterday's on both sides", unchanged: 'unchanged' };
  const SHORT = { normal: 'normal', variation: 'variation', trend: 'trend', neutral: 'neutral', 'neutral-extreme': 'neutral' };
  const TINY = { normal: 'N', variation: 'NV', trend: 'T', neutral: 'Nt', 'neutral-extreme': 'Nt' };      // a session too narrow for the word
  const OT = { drive: 'drive', 'test-drive': 'test, then drive', 'rejection-reverse': 'rejected, reversed', auction: 'auction, two-sided' };
  const SHAPE = { D: 'D · balanced', P: 'P · wide at the top, thin below', b: 'b · wide at the bottom, thin above', thin: 'thin · one way, little overlap' };
  const BU = { 'long-buildup': 'long build-up', 'short-covering': 'short covering', 'short-buildup': 'short build-up', 'long-unwinding': 'long unwinding' };
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const dayParts = d => { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(String(d || '')); if (!m) return null; return { dow: DOW[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()], dd: +m[3], mon: MON[+m[2] - 1] }; };
  const shortDay = d => { const p = dayParts(d); return p ? `${p.dd} ${p.mon}` : String(d); };
  const longDay = d => { const p = dayParts(d); return p ? `${p.dow} ${p.dd} ${p.mon}` : String(d); };
  // How many decimals the short form of a price keeps: those its row needs (a row of 0.05 or 0.25 two, of 0.5 or 2.5 one), so a
  // stock of fifty rupees never reads "VA 50–50".
  const shortDp = row => { const p = Math.round(row * 100); return p % 100 === 0 ? 0 : p % 10 === 0 ? 1 : 2; };
  const hhmm = m => { const t = MIN0 + m; return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
  const signed = (x, K) => (x > 0 ? '+' : x < 0 ? '−' : '') + K(Math.abs(x));
  const mOf = b => { if (b.m != null) return b.m; const m = /[T ](\d\d):(\d\d)/.exec(String(b.ts || '')); return m ? (+m[1]) * 60 + (+m[2]) - MIN0 : -1; };

  // list: sessions oldest first, each {day, mins} (one-minute bars with m = minutes since 09:15, or ts). A session without a
  // bar is left out. Every session is on one grid, the rows of the last session (from its first price), opts.mul times
  // as high when given, so the rows line up across the chart. Each session: its
  // letters P, volume and delta at each price V, half hours per, counts st, the two ends E, the kind of day, its single
  // prints, the running delta of its half hours cvd, and its total volume and delta. naked = the points of control of
  // earlier sessions that no later session has traded at. The last session also carries dev: its point of control and value
  // area as they stood at the end of each of its half hours (the last entry is the session's own).
  // Also on each session: ot = how it opened (ScanTPO.openType), otf = who is in control (one-time framing), shape (on the
  // stock's own row, so the row buttons do not change it), vwap, and oi = {d, pct, label}, its change of open interest from
  // its first bar with what that was against the price (null when none is stored). On the model: balance (the sessions
  // before the last whose value overlaps) and left = what earlier sessions left open, in session order: a poor high or low
  // no later session has traded through ({kind: 'poor-high' | 'poor-low', k, day, p}) and the rows of their single prints
  // no later session has traded in ({kind: 'single', k, day, lo, hi, p: the middle}).
  const oiOf = (per, P) => {
    const a = per.find(q => q.oi != null), z = per.slice().reverse().find(q => q.oi != null);
    if (!a || a.doi == null) return null;
    const first = a.oi - a.doi, d = z.oi - first;
    return first > 0 ? { d, pct: Math.round(d / first * 10000) / 100, label: TP.buildup(P.last - P.open, d, first, 0.0025) } : null;
  };
  function build(list, opts) {
    // opts.base = the stock's row for the month (the page works it out, see ScanTPO.anchorDay); without it the last session's own
    const mul = (opts && opts.mul) || 1, sessions = [], have = (list || []).filter(s => s.mins && s.mins.length), P0 = have.length ? TP.profile(have[have.length - 1].mins, opts && opts.base ? { row: opts.base } : undefined) : null;
    const base = P0 ? P0.row : 0, row = P0 ? Math.round(base * 100 * mul) / 100 : 0, o = { row };
    if (P0) have.forEach(s => {
      const P = TP.profile(s.mins, o);
      if (!P) return;
      const V = TP.volume(s.mins, o), per = TP.periods(s.mins, o), st = TP.stats(P, per);
      let acc = 0;
      sessions.push({ day: s.day, mins: s.mins, row, base, P, V, per, st, E: TP.ends(P), type: TP.dayType(P, st, base), sing: TP.singles(P), cvd: per.map(q => q.d == null ? null : (acc += q.d)), delta: V ? V.delta : null, vol: V ? V.total : 0,
        ot: TP.openType(s.mins), otf: TP.otf(per), shape: TP.shape(mul === 1 ? P : TP.profile(s.mins, { row: base })), vwap: TP.vwap(s.mins), oi: oiOf(per, P) });
    });
    const left = [], Rr = Math.round(row * 100);
    sessions.forEach((s, k) => {
      const later = sessions.slice(k + 1);
      if (!later.length) return;
      if (s.E.high.poor && later.every(t => t.P.hi <= s.E.high.px)) left.push({ kind: 'poor-high', k, day: s.day, p: s.E.high.px });
      if (s.E.low.poor && later.every(t => t.P.lo >= s.E.low.px)) left.push({ kind: 'poor-low', k, day: s.day, p: s.E.low.px });
      if (!s.sing.length) return;
      const seen = new Set();
      later.forEach(t => t.P.rows.forEach(r => { if (r.n) seen.add(r.i); }));
      s.sing.forEach(g => {
        const a = Math.round(Math.round(g.lo * 100) / Rr), z = Math.round(Math.round(g.hi * 100) / Rr) - 1;
        for (let i = a, run = null; i <= z + 1; i++) {
          if (i <= z && !seen.has(i)) { if (run == null) run = i; continue; }
          if (run != null) { const lo = run * Rr / 100, hi = i * Rr / 100; left.push({ kind: 'single', k, day: s.day, lo, hi, p: (lo + hi) / 2 }); run = null; }
        }
      });
    });
    const T = sessions[sessions.length - 1];
    if (T) T.dev = T.per.map((q, i) => { if (i === T.per.length - 1) return { j: q.j, poc: T.P.poc, val: T.P.val, vah: T.P.vah }; const D = TP.profile(T.mins.filter(b => mOf(b) < (q.j + 1) * TP.PERIOD), { row: T.row }); return { j: q.j, poc: D.poc, val: D.val, vah: D.vah }; });
    const naked = TP.untouched(sessions.map(s => ({ poc: s.P.poc, lo: s.P.lo, hi: s.P.hi, a: s.P.pocRow.p, b: s.P.pocRow.p + row }))).filter(u => u.by == null).map(u => ({ k: u.k, day: sessions[u.k].day, poc: u.poc }));
    return { sessions, naked, left, balance: TP.balance(sessions.map(s => ({ val: s.P.val, vah: s.P.vah }))), mul };
  }

  // The last n sessions together: the volume at each price of all their bars, on the rows of the last session, with its
  // heaviest row (poc) and the rows around it that hold 70 % of the volume. null without a session. Kept on the model.
  function composite(model, n) {
    const S = model.sessions.slice(-Math.max(1, n || 1)), T = S[S.length - 1];
    if (!T) return null;
    if (model._comp && model._comp.n === S.length) return model._comp;
    const V = TP.volume([].concat(...S.map(s => s.mins)), { row: T.row });
    return (model._comp = V ? Object.assign(V, { n: S.length, nodes: TP.nodes(V) }) : null);      // nodes = its heavy and thin prices
  }

  // The price window for the last n sessions on a plot Hp pixels high: all of them (three rows of room either side, where
  // the high and the low are written) when their
  // rows are then tall enough for letters, or when `all` asks for it; else the last session whole with as much of the one
  // before as letters allow; a last session too tall even for that is shown whole. A window that would leave more than half
  // of the shown sessions out of sight altogether is not taken: every session is then shown whole.
  function fit(model, n, Hp, all) {
    const S = model.sessions.slice(-Math.max(1, n || 1));
    if (!S.length) return null;
    const T = S[S.length - 1], pad = T.row * 3, lo = Math.min(...S.map(s => s.P.lo)) - pad, hi = Math.max(...S.map(s => s.P.hi)) + pad, span = Hp / LETTER_MIN * T.row;
    if (all || hi - lo <= span) return { lo, hi, all: true };
    const tlo = T.P.lo - pad, thi = T.P.hi + pad, Y = S[S.length - 2];
    const seen = w => S.filter(s => s.P.lo > w.hi || s.P.hi < w.lo).length * 2 > S.length ? { lo, hi, all: true } : w;
    if (thi - tlo >= span || !Y) return seen({ lo: tlo, hi: thi });
    const mid = (Math.min(tlo, Y.P.lo) + Math.max(thi, Y.P.hi)) / 2, a = Math.max(thi - span, Math.min(tlo, mid - span / 2));
    return seen({ lo: a, hi: a + span });
  }

  // Where everything goes on a canvas W x H (CSS pixels). view: n sessions, the switches split / vol / delta, and a price
  // window lo..hi of its own (else fit(), `all` for every shown session). From the top: 32 px of headings, the price plot,
  // the delta of each half hour (when delta is on), a line of times, five lines of numbers. The sessions share the width,
  // the last one wider (split into half hours when it has the room). Inside a session, left to right: the half hours (last
  // session only), the letters, volume, delta; letters come first, so a narrow session gives up delta, then volume. A
  // session draws letters when a row is tall and wide enough for them, else a block a letter; all that draw letters draw
  // them in one size, and the sessions before the last one are drawn alike (blocks for all when one has no room for
  // letters). view.comp asks for a column right of the sessions for all of them together (two sessions or more, a plot of
  // 520 px or more).
  function layout(model, W, H, view) {
    view = view || {};
    const N = model.sessions.length, n = Math.min(Math.max(1, view.n || 3), N), first = N - n;
    // the price scale: 62 px (80 on a wide canvas), more when the highest price printed with two decimals needs it
    const digits = String(Math.floor(Math.max(1, ...model.sessions.slice(first).map(s => s.P.hi)))).length, chars = digits + (digits > 3 ? 1 + Math.floor((digits - 4) / 2) : 0) + 3;
    const pL = 8, axW = Math.max(W > 700 ? 80 : 62, Math.ceil(chars * (W > 700 ? 7.2 : 6.6)) + 8), pT = 32, gap = 6, Hd = view.delta ? 50 : 0, Ht = 13, Hs = 5 * 13 + 6;
    // the open interest of the half hours: a strip of its own under the delta, only when a shown session has any stored
    const Ho = view.oi && model.sessions.slice(first).some(s => s.per.some(q => q.doi != null)) ? 34 : 0, go = Ho ? 4 : 0;
    const Hp = Math.max(60, H - pT - gap - Hd - go - Ho - Ht - 4 - Hs - 2), plotW = W - pL - axW, yd0 = pT + Hp + gap, yo0 = yd0 + Hd + go;
    const out = { W, H, pL, pT, axW, plotW, Hp, Hd, Ho, yd0, yo0, yt: yo0 + Ho + 11, ys0: yo0 + Ho + Ht + 4, Hs, n, first, slots: [], lo: 0, hi: 1, auto: true, all: false };
    if (!n) return out;
    const own = view.lo != null && view.hi != null && view.hi > view.lo, win = own ? { lo: view.lo, hi: view.hi } : fit(model, n, Hp, view.all);
    out.lo = win.lo; out.hi = win.hi; out.auto = !own; out.all = !!win.all;
    const wT = n === 1 ? 1 : view.split ? 1.9 : 1.2, wsum = n - 1 + wT, cw = view.comp && n > 1 && plotW >= 520 ? clamp(plotW * 0.09, 36, 64) : 0, slotsW = plotW - (cw ? cw + 8 : 0);
    out.comp = cw ? { x0: pL + plotW - cw - 4, w: cw } : null;
    let x = pL;
    for (let k = first; k < N; k++) {
      const s = model.sessions[k], last = k === N - 1, w = slotsW * (last ? wT : 1) / wsum, x0 = x, x1 = x + w, inner = w - 10;
      x = x1;
      let vw = view.vol ? clamp(inner * 0.2, 18, 56) : 0, dw = view.delta ? clamp(inner * 0.14, 14, 40) : 0, sw = 0;
      const room = () => inner - (vw ? vw + 4 : 0) - (dw ? dw + 4 : 0);
      if (room() < 60 && dw) dw = 0;
      if (room() < 60 && vw) vw = 0;
      if (last && view.split && room() >= COLS * 6 + 8 + 56) sw = Math.min(room() * 0.58, COLS * 13);
      const lw = room() - (sw ? sw + 8 : 0), lx = x0 + 6 + (sw ? sw + 8 : 0), vx = lx + lw + 4, dx = vx + (vw ? vw + 4 : 0);
      const rh = Hp * s.row / (out.hi - out.lo), maxN = Math.max(1, ...s.P.rows.map(r => r.n)), fs = Math.min(FS_MAX, rh - 0.6, lw / maxN / ADV), letters = rh >= LETTER_MIN - 1e-6 && fs >= FS_MIN;
      out.slots.push({ k, last, x0, x1, rh, fs: letters ? fs : 0, mode: letters ? 'letters' : 'blocks', cell: letters ? fs * ADV : clamp(lw / Math.max(maxN, 8), 1.5, 6),
        split: sw ? { x0: x0 + 6, w: sw, col: sw / COLS, mode: letters && sw / COLS >= fs * ADV + 1 ? 'letters' : 'bars' } : null,
        let: { x0: lx, w: lw }, vol: vw ? { x0: vx, w: vw } : null, del: dw ? { x0: dx, w: dw } : null,
        strip: sw ? { x0: x0 + 6, col: sw / COLS } : { x0: x0 + 6, col: (w - 12) / COLS } });
    }
    const early = out.slots.filter(q => !q.last);      // the sessions before the last one are drawn alike
    if (early.some(q => q.mode === 'blocks')) early.forEach(q => { if (q.mode === 'letters') { const maxN = Math.max(1, ...model.sessions[q.k].P.rows.map(r => r.n)); q.mode = 'blocks'; q.fs = 0; q.cell = clamp(q.let.w / Math.max(maxN, 8), 1.5, 6); } });
    const blk = out.slots.filter(q => q.mode === 'blocks' && !q.last), cell = Math.min(...blk.map(q => q.cell));
    blk.forEach(q => { q.cell = cell; });
    const lit = out.slots.filter(q => q.mode === 'letters'), fs = Math.min(...lit.map(q => q.fs));
    lit.forEach(q => { q.fs = fs; q.cell = fs * ADV; if (q.split) q.split.mode = q.split.col >= fs * ADV + 1 ? 'letters' : 'bars'; });
    return out;
  }

  // What is under a point: the session k, the part ('split', 'letters', 'vol', 'delta' on the plot, 'pane' on the delta of the
  // half hours, 'oi' on their open interest), the half hour j where there is one, the price on the plot. null outside the sessions.
  function hit(L, x, y) {
    if (!L || !L.slots.length) return null;
    if (L.comp && x >= L.comp.x0 - 2 && x < L.comp.x0 + L.comp.w + 2) return y >= L.pT && y <= L.pT + L.Hp ? { k: null, part: 'comp', j: null, price: L.hi - (y - L.pT) / L.Hp * (L.hi - L.lo) } : null;
    const s = L.slots.find(q => x >= q.x0 && x < q.x1);
    if (!s) return null;
    if (y >= L.pT && y <= L.pT + L.Hp) {
      const price = L.hi - (y - L.pT) / L.Hp * (L.hi - L.lo);
      if (s.split && x >= s.split.x0 && x < s.split.x0 + s.split.w) return { k: s.k, part: 'split', j: Math.floor((x - s.split.x0) / s.split.col), price };
      return { k: s.k, part: s.del && x >= s.del.x0 - 2 ? 'delta' : s.vol && x >= s.vol.x0 - 2 ? 'vol' : 'letters', j: null, price };
    }
    if (L.Hd && y >= L.yd0 && y <= L.yd0 + L.Hd) { const j = Math.floor((x - s.strip.x0) / s.strip.col); return j >= 0 && j < COLS ? { k: s.k, part: 'pane', j, price: null } : null; }
    if (L.Ho && y >= L.yo0 && y <= L.yo0 + L.Ho) { const j = Math.floor((x - s.strip.x0) / s.strip.col); return j >= 0 && j < COLS ? { k: s.k, part: 'oi', j, price: null } : null; }
    return null;
  }

  // The words for what hit() found: a half hour (its times, range, volume and delta) or a row (its prices, letters, volume
  // and delta). fmt prints a price, K a quantity.
  function describe(model, L, h, fmt, K) {
    if (h && h.part === 'comp') {
      const X = composite(model, L.n);
      if (!X) return '';
      const R = Math.round(X.row * 100), i = Math.floor(Math.round(h.price * 100) / R), r = X.rows.find(x => x.i === i);
      return `${X.n} session${X.n > 1 ? 's' : ''} · ${fmt(i * R / 100)}–${fmt((i + 1) * R / 100)} · vol ${K(r ? r.v : 0)}`;
    }
    const s = h && model.sessions[h.k];
    if (!s) return '';
    const head = shortDay(s.day);
    if (h.j != null) {
      const q = s.per.find(p => p.j === h.j);
      if (!q) return head;
      const bu = BU[TP.buildup(q.c - q.o, q.doi, q.oi)], oi = q.doi == null ? '' : ` · OI ${signed(q.doi, K)}${bu ? ` (${bu})` : ''}`;
      return `${head} · ${q.s} ${hhmm(q.j * TP.PERIOD)}–${hhmm(Math.min(SESSION, (q.j + 1) * TP.PERIOD))} · H ${fmt(q.h)}  L ${fmt(q.l)} · vol ${K(q.v)}${q.d == null ? '' : ' · Δ ' + signed(q.d, K)}${oi}`;
    }
    if (h.price == null) return head;
    const R = Math.round(s.row * 100), i = Math.floor(Math.round(h.price * 100) / R), r = s.P.rows.find(x => x.i === i), v = s.V && s.V.rows.find(x => x.i === i);
    if (!r) return `${head} · ${fmt(h.price)}`;
    return `${head} · ${fmt(r.p)}–${fmt((r.i + 1) * R / 100)} · ${r.n} TPO ${r.s}${v ? ` · vol ${K(v.v)}` + (s.delta == null ? '' : ` · Δ ${signed(v.d, K)}`) : ''}`;
  }

  // The last session in words, one {k, v} a line: the kind of day so far, where it opened against the session before, its
  // first hour (against the average of the sessions before when three or more are loaded), how far it went beyond it and in
  // which half hours, its value area against yesterday's, the letters above and below the point of control, the rotation
  // factor, its single prints, and the earlier points of control still untouched (the arrow says which side of the last
  // price they are on). Also: how it opened (so far, until 09:45), who is in control (from three finished half hours), the shape
  // (from two hours in), balance (when the sessions before overlap), the VWAP and the day's change of open interest.
  // g says what a line is: 'story' (what kind of day it is) or 'numbers'; t, where a line has one, is a note for its tooltip.
  function read(model, fmt) {
    const S = model.sessions, T = S[S.length - 1], Yd = S[S.length - 2], out = [];
    if (!T) return out;
    const st = T.st, P = T.P, done = !!(P.ib && P.ib.done);
    out.push({ g: 'story', k: 'day type so far', v: TP.typeLabel(T.type) || (P.ib ? 'first hour not over' : 'first hour not stored') });
    if (T.ot) out.push({ g: 'story', k: 'opening', v: OT[T.ot.type] + (T.ot.dir ? ' ' + T.ot.dir : '') + (T.ot.done ? '' : ' · so far') });
    if (Yd) out.push({ g: 'story', k: 'open', v: OPEN[TP.openWhere(P.open, Yd.P)] });
    if (st.ib != null) {
      const ibs = S.slice(0, -1).filter(s => s.P.ib && s.P.ib.done).map(s => s.st.ib), avg = ibs.reduce((t, x) => t + x, 0) / (ibs.length || 1);
      const late = P.from >= 5;      // the stored bars begin part of the way into the first hour: its range is of those bars only
      out.push({ g: 'numbers', k: 'first hour', v: fmt(st.ib) + (!done ? ' so far' : '') + (late ? ` · bars from ${hhmm(P.from)}` : done && ibs.length >= 3 && avg > 0 ? ` · ${(st.ib / avg).toFixed(1)}× its ${ibs.length}-session average` : '') });
    }
    if (st.extUp != null) {
      const part = (e, by, ar) => !(e > 0) ? '' : e >= T.base ? `${ar} ${fmt(e)} (${!(st.ib > 0) ? '—' : e / st.ib < 0.05 ? '<0.1' : (e / st.ib).toFixed(1)}×)${by ? ' by ' + by : ''}` : `${ar} ${fmt(e)}, under one row`;      // under one usual row it does not count for the kind of day
      out.push({ g: 'numbers', k: 'beyond it', v: [part(st.extUp, st.upBy, '↑'), part(st.extDn, st.dnBy, '↓')].filter(Boolean).join(' · ') || 'not so far' });
    }
    if (T.per.filter(q => q.done !== false).length >= 3) { const f = T.otf;
      out.push({ g: 'story', k: 'in control', v: f.dir === 'up' ? `buyers · no lower low for ${f.n} half hours, since ${f.from}` : f.dir === 'down' ? `sellers · no higher high for ${f.n} half hours, since ${f.from}` : 'neither side · the half hours overlap' }); }
    if (T.shape) out.push({ g: 'story', k: 'shape', v: T.shape.type === 'double' ? `two distributions · split ${fmt(T.shape.lo)}–${fmt(T.shape.hi)}` : SHAPE[T.shape.type] });
    if (Yd) out.push({ g: 'story', k: 'value vs yesterday', v: MIG[TP.migration(P, Yd.P)] });
    if (model.balance) { const b = model.balance; out.push({ g: 'story', k: 'balance', v: `${b.n} sessions overlap: ${fmt(b.lo)}–${fmt(b.hi)}, price ${TP.where(P.last, b.lo, b.hi)} it` }); }
    out.push({ g: 'numbers', k: 'letters above / below POC', v: `${st.above} / ${st.below}` });
    out.push({ g: 'numbers', k: 'rotation factor', v: (st.rf > 0 ? '+' : st.rf < 0 ? '−' : '') + Math.abs(st.rf) });
    if (T.vwap != null) { const d = Math.round(P.last * 100) - Math.round(T.vwap * 100); out.push({ g: 'numbers', k: 'VWAP', v: `${fmt(T.vwap)} · price ${d > 0 ? 'above' : d < 0 ? 'below' : 'at'} it` }); }
    if (T.oi) out.push({ g: 'numbers', k: 'OI on the day', v: `${T.oi.d > 0 ? '+' : T.oi.d < 0 ? '−' : ''}${Math.abs(T.oi.pct).toFixed(2)} %${T.oi.label ? ' · ' + BU[T.oi.label] : ''}`,
      t: 'The change of open interest since the session\'s first bar, named by the day\'s price change (open to last). The OI card above names the last 30 minutes, so the two words can differ. In expiry week positions roll to the next month and open interest falls.' });
    out.push({ g: 'numbers', k: 'single prints', v: T.sing.length ? T.sing.map(g => `${fmt(g.lo)}–${fmt(g.hi)} (${g.s})`).join(', ') : 'none' });
    if (S.length > 1) out.push({ g: 'numbers', k: 'untouched POCs', v: model.naked.length ? model.naked.map(u => `${shortDay(u.day)} ${fmt(u.poc)} ${u.poc > P.last ? '↑' : '↓'}`).join(' · ') : `none in the ${S.length - 1} before` });
    return out;
  }

  // The first hour's range 1.5 and 2 times over, above its high and below its low, where the session has not been yet:
  // [{m: '1.5' | '2', p, up: 1 | -1}], upward first. Prices are compared in paise (800.6 + 2.2 is 802.8000000000001, and a
  // high of 802.80 has reached it). Nothing before the first hour is over or when it has no range.
  function ibMarks(P) {
    const ib = P && P.ib && P.ib.done ? P.ib.h - P.ib.l : 0, c = x => Math.round(x * 100);
    if (!(ib > 0)) return [];
    return [[P.ib.h + ib / 2, '1.5', 1], [P.ib.h + ib, '2', 1], [P.ib.l - ib / 2, '1.5', -1], [P.ib.l - ib, '2', -1]]
      .filter(([p, , up]) => up > 0 ? c(p) > c(P.hi) : c(p) < c(P.lo)).map(([p, m, up]) => ({ m, p: c(p) / 100, up }));
  }

  // The profile's reference prices on either side of the last price, the nearest first, at most `max` (5) a side (more =
  // how many lie further away): earlier points of control nothing has traded at since, poor highs and lows nothing has
  // traded through, single prints not traded since (their nearer edge), the first hour's range 1.5 and 2 times over where
  // the day has not been yet, the two ends of a balance, and the heavy and thin prices of the last n sessions' volume
  // together. Each {p, t: a short name, tip: the same in a sentence, pct: the distance in % of the last price}.
  // `at` = the price to measure from when the caller has a newer one than the model's last stored minute (the live price).
  function refs(model, n, max, at) {
    const S = model.sessions, T = S[S.length - 1], out = { last: null, above: [], below: [], more: { above: 0, below: 0 } }, cap = max || 5;
    if (!T) return out;
    const px = out.last = at != null && isFinite(at) ? at : T.P.last, all = [], add = (p, t, tip) => { if (p != null && isFinite(p)) all.push({ p: Math.round(p * 100) / 100, t, tip }); };
    model.naked.forEach(u => add(u.poc, 'nPOC ' + shortDay(u.day), `point of control of ${shortDay(u.day)}, not traded at since`));
    model.left.forEach(u => { const d = shortDay(u.day);
      if (u.kind === 'single') { if (px < u.lo || px > u.hi) add(px < u.lo ? u.lo : u.hi, 'singles ' + d, `single prints of ${d}, not traded since`); }
      else add(u.p, (u.kind === 'poor-high' ? 'poor H ' : 'poor L ') + d, `poor ${u.kind === 'poor-high' ? 'high' : 'low'} of ${d}, not traded through since`); });
    ibMarks(T.P).forEach(x => add(x.p, 'IB ×' + x.m, `the first hour's range ${x.m} times over, ${x.up > 0 ? 'upward' : 'downward'}: not reached today`));
    if (model.balance) { const b = model.balance, w = `the value areas of the ${b.n} sessions before today, which overlap`; add(b.hi, 'balance high', 'top of ' + w); add(b.lo, 'balance low', 'bottom of ' + w); }
    const X = composite(model, n);
    if (X && X.nodes) { X.nodes.hvn.forEach(q => add(q.p, 'heavy vol', `a price with the most volume around it in the last ${X.n} sessions together`));
      X.nodes.lvn.forEach(q => add(q.p, 'thin vol', `the thinnest price between two heavy ones in the last ${X.n} sessions together`)); }
    const pct = p => Math.round(Math.abs(p - px) / px * 10000) / 100, side = (f, cmp) => all.filter(f).sort(cmp).map(x => Object.assign(x, { pct: pct(x.p) }));
    const up = side(x => x.p > px, (a, b) => a.p - b.p), dn = side(x => x.p < px, (a, b) => b.p - a.p);
    out.above = up.slice(0, cap); out.below = dn.slice(0, cap); out.more = { above: up.length - out.above.length, below: dn.length - out.below.length };
    return out;
  }

  // The price window f times as tall around a price (the middle when none is given); refused under six rows or over `max`.
  function zoom(v, f, at, row, max) {
    const k = at == null ? (v.lo + v.hi) / 2 : at, lo = k - (k - v.lo) * f, hi = k + (v.hi - k) * f;
    return hi - lo < row * 6 || hi - lo > max ? { lo: v.lo, hi: v.hi } : { lo, hi };
  }
  function pan(v, d) { return { lo: v.lo + d, hi: v.hi + d }; }

  // Paint the model on a 2D context already scaled to CSS pixels. th: colours {fg, bg, muted, line, bull, bear, amber, tpo,
  // vp, dark}. o: hover {x, y} or null, fmt(price, digits), K(quantity), marks / naked (false hides them), note (words after
  // the last session's date).
  function draw(ctx, model, L, th, o) {
    o = o || {};
    const { W, H, pL, pT, Hp, axW, lo, hi } = L, fmt = o.fmt || (x => String(x)), K = o.K || String;
    const xAx = W - axW, yEnd = pT + Hp, Y = p => pT + (hi - p) / (hi - lo) * Hp, big = W > 700;
    const font = (s, bold) => { ctx.font = `${bold ? '600 ' : ''}${s}px JetBrains Mono, monospace`; };
    const PC = [];
    for (let j = 0; j < COLS; j++) PC.push(`hsl(${Math.round(200 + j / (COLS - 1) * 115)}, ${th.dark ? '72%, 72%' : '60%, 40%'})`);
    const pc = j => PC[clamp(j, 0, COLS - 1)];
    const fitT = (list, w) => list.find(t => ctx.measureText(t).width <= w) || '';
    const h = o.hover ? hit(L, o.hover.x, o.hover.y) : null;
    ctx.clearRect(0, 0, W, H); ctx.lineWidth = 1; ctx.setLineDash([]); ctx.globalAlpha = 1; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    if (!L.slots.length) { font(12); ctx.fillStyle = th.muted; ctx.fillText('no stored session to show', pL + 4, pT + 14); return; }
    const N = model.sessions.length, T = model.sessions[N - 1], Yd = model.sessions[N - 2], tSlot = L.slots[L.slots.length - 1], tags = [];
    const hl = (p, x0, x1, col, dash, al, w) => {
      if (p <= lo || p >= hi || x1 <= x0) return false;
      const y = Math.round(Y(p)) + .5;
      ctx.strokeStyle = col; ctx.globalAlpha = al; ctx.lineWidth = w || 1; ctx.setLineDash(dash || []); ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1; ctx.lineWidth = 1; return true;
    };
    const band = (p1, p2, x0, w, col, al) => { const y1 = Math.max(pT, Y(p1)), y2 = Math.min(yEnd, Y(p2)); if (y2 - y1 < .5 || w <= 0) return; ctx.fillStyle = col; ctx.globalAlpha = al; ctx.fillRect(x0, y1, w, y2 - y1); ctx.globalAlpha = 1; };

    // the price grid
    font(big ? 12 : 11);
    const raw = (hi - lo) / (Hp / 46), mag = Math.pow(10, Math.floor(Math.log10(raw))), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) || raw;
    for (let p = Math.ceil(lo / step) * step; p < hi; p += step) {
      const y = Math.round(Y(p)) + .5;
      ctx.strokeStyle = th.line; ctx.globalAlpha = .6; ctx.beginPath(); ctx.moveTo(pL, y); ctx.lineTo(xAx, y); ctx.stroke(); ctx.globalAlpha = 1;
      tags.push({ t: fmt(p), y: Y(p), col: th.muted, prio: 0 });
    }
    const lab = (n, p) => fitT([n + ' ' + fmt(p)].concat(Math.abs(p - Math.round(p)) < 1e-9 ? [n + ' ' + fmt(p, 0)] : []), axW - 9) || n;      // the price with the name where it fits, never rounded

    // lines that run on from one session into the next: yesterday's value area and point of control across the last session,
    // and the earlier points of control nothing has traded at since, out to the price scale
    if (Yd && tSlot.last) [['yVAH', Yd.P.vah, .5], ['yPOC', Yd.P.poc, .6], ['yVAL', Yd.P.val, .5]].forEach(([n, p, pr]) => { if (hl(p, tSlot.x0 + 1, xAx, th.tpo, [2, 3], .75)) tags.push({ t: lab(n, p), y: Y(p), col: th.tpo, prio: pr }); });
    if (o.naked !== false) model.naked.forEach(u => {
      if (u.k === N - 2) return;
      const sl = L.slots.find(q => q.k === u.k), x0 = sl ? sl.let.x0 + sl.let.w : pL;
      if (!hl(u.poc, x0, xAx, th.tpo, [7, 4], .55)) return;
      tags.push({ t: lab('nPOC', u.poc), y: Y(u.poc), col: th.tpo, prio: .4 });
      font(9); ctx.fillStyle = th.tpo; ctx.globalAlpha = .9; const t = shortDay(u.day); ctx.fillText(t, xAx - ctx.measureText(t).width - 4, Y(u.poc) - 3); ctx.globalAlpha = 1; font(big ? 12 : 11);
    });
    // what earlier sessions left open, out to the price scale: a poor high or low nothing has traded through (amber dashes,
    // named at the right), the rows of single prints nothing has traded in since (a faint amber band)
    if (o.naked !== false) (model.left || []).forEach(u => {
      const sl = L.slots.find(q => q.k === u.k), x0 = sl ? sl.let.x0 + sl.let.w : pL;
      if (u.kind === 'single') { band(u.hi, u.lo, x0, xAx - x0, th.amber, .09); return; }
      if (!hl(u.p, x0, xAx, th.amber, [5, 4], .55)) return;
      const t = (u.kind === 'poor-high' ? 'poor high ' : 'poor low ') + shortDay(u.day);
      font(9); ctx.fillStyle = th.amber; ctx.globalAlpha = .9; ctx.fillText(t, xAx - ctx.measureText(t).width - 4, Y(u.p) + (u.kind === 'poor-high' ? -3 : 10)); ctx.globalAlpha = 1; font(big ? 12 : 11);
    });
    // the last session's VWAP, as the candle chart draws it
    if (o.marks !== false && T.vwap != null && hl(T.vwap, tSlot.x0 + 1, xAx, th.vwap || th.fg, [], .7)) tags.push({ t: lab('VWAP', T.vwap), y: Y(T.vwap), col: th.vwap || th.fg, prio: .45 });
    const px = T.P.last;
    hl(px, tSlot.x0 + 1, xAx, th.fg, [1, 3], .6);

    L.slots.forEach(sl => {
      const s = model.sessions[sl.k], P = s.P, V = s.V, R = Math.round(s.row * 100), mine = h && h.k === sl.k, hp = mine && h.j != null ? h.j : null, hr = mine && h.price != null ? Math.floor(Math.round(h.price * 100) / R) : null;
      const yT = i => Y((i + 1) * R / 100), yB = i => Y(i * R / 100), g = sl.rh >= 3 ? 1 : 0, lx = sl.let.x0, lw = sl.let.w, ww = sl.x1 - sl.x0;
      // the line between two sessions, the date, the kind of day
      if (sl.x0 > pL + 1) { ctx.strokeStyle = th.line; ctx.beginPath(); ctx.moveTo(Math.round(sl.x0) + .5, 4); ctx.lineTo(Math.round(sl.x0) + .5, L.yo0 + L.Ho); ctx.stroke(); }
      font(12, sl.last); ctx.fillStyle = sl.last ? th.fg : th.muted;
      const dl = longDay(s.day), nt = sl.last && o.note ? ' · ' + o.note : '';
      ctx.fillText(fitT([dl + nt, dl, shortDay(s.day), String(+s.day.slice(8, 10))], ww - 8), sl.x0 + 6, 13);
      font(11); ctx.fillStyle = th.fg; ctx.globalAlpha = sl.last ? .9 : .7;
      const ar = s.type && s.type.dir ? (s.type.dir === 'up' ? ' ↑' : ' ↓') : '', tx = sl.split ? lx : sl.x0 + 6;
      if (s.type) ctx.fillText(fitT([TP.typeLabel(s.type), SHORT[s.type.type] + ar, TINY[s.type.type] + ar.trim()], sl.x1 - tx - 4), tx, 27);
      ctx.globalAlpha = 1;
      if (sl.split && sl.split.col >= 5.5) { font(clamp(sl.split.col * 1.5, 8, 10)); for (let j = 0; j < COLS; j++) { const t = TP.letter(j); ctx.fillStyle = pc(j); ctx.globalAlpha = hp === j ? 1 : s.per.some(q => q.j === j) ? .9 : .3; ctx.fillText(t, sl.split.x0 + j * sl.split.col + (sl.split.col - ctx.measureText(t).width) / 2, 27); } ctx.globalAlpha = 1; }

      ctx.save(); ctx.beginPath(); ctx.rect(sl.x0, pT, ww, Hp); ctx.clip();
      // behind the letters: the value area, single prints, the row and the half hour under the pointer
      band(P.vah, P.val, lx - 2, lw + 2, th.tpo, .1);
      if (o.marks !== false) s.sing.forEach(q => band(q.hi, q.lo, lx - 2, lw + 2, th.amber, .18));
      if (hr != null) band((hr + 1) * R / 100, hr * R / 100, sl.x0 + 1, ww - 1, th.fg, .09);
      if (hp != null && sl.split && mine) { ctx.fillStyle = th.fg; ctx.globalAlpha = .07; ctx.fillRect(sl.split.x0 + hp * sl.split.col, pT, sl.split.col, Hp); ctx.globalAlpha = 1; }

      // the half hours of the last session, one column each, with the first hour's high and low drawn on through them
      if (sl.split) {
        const sp = sl.split;
        if (P.ib && P.ib.done) [P.ib.h, P.ib.l].forEach(p => hl(p, sp.x0 + sp.col * 2, sp.x0 + sp.w, th.fg, [3, 3], .35));
        if (s.dev) {      // where the point of control and the value area stood after each half hour: steps from column to column
          const step = (key, al, w, dash) => { ctx.strokeStyle = th.tpo; ctx.globalAlpha = al; ctx.lineWidth = w; ctx.setLineDash(dash); ctx.beginPath();
            s.dev.forEach((d, i) => { const y = clamp(Y(d[key]), pT, yEnd), xa = sp.x0 + d.j * sp.col, xb = i === s.dev.length - 1 ? sp.x0 + sp.w : sp.x0 + s.dev[i + 1].j * sp.col; if (i) ctx.lineTo(xa, y); else ctx.moveTo(xa, y); ctx.lineTo(xb, y); });
            ctx.stroke(); ctx.setLineDash([]); ctx.lineWidth = 1; ctx.globalAlpha = 1; };
          step('vah', .4, 1, [2, 2]); step('val', .4, 1, [2, 2]); step('poc', .7, 1.5, []);
        }
        if (sp.mode === 'letters') {
          font(sl.fs); const adv = ctx.measureText('M').width, base = sl.fs * .36;
          s.per.forEach(q => { const x = sp.x0 + q.j * sp.col + (sp.col - adv) / 2; ctx.fillStyle = hp === q.j ? th.fg : pc(q.j); ctx.globalAlpha = hp != null && hp !== q.j ? .45 : 1;
            for (let i = q.a; i <= q.z; i++) { const yb = yB(i), yt = yT(i); if (yb < pT || yt > yEnd) continue; ctx.fillText(q.s, x, (yt + yb) / 2 + base); } });
        } else s.per.forEach(q => { const yt = Math.max(pT, yT(q.z)), yb = Math.min(yEnd, yB(q.a)); if (yb <= yt) return; ctx.fillStyle = hp === q.j ? th.fg : pc(q.j); ctx.globalAlpha = hp != null && hp !== q.j ? .4 : .85; ctx.fillRect(sp.x0 + q.j * sp.col + 1, yt, Math.max(1, sp.col - 2), yb - yt); });
        ctx.globalAlpha = 1;
      }

      // the letters (or a block a letter), each in the colour of its half hour; the row of the point of control shaded
      let unit = sl.cell;
      if (sl.mode === 'letters') {
        font(sl.fs); unit = ctx.measureText('M').width; const base = sl.fs * .36;
        P.rows.forEach(r => { if (!r.n) return; const yt = yT(r.i), yb = yB(r.i); if (yb < pT || yt > yEnd) return;
          if (r === P.pocRow) { ctx.fillStyle = th.tpo; ctx.globalAlpha = .3; ctx.fillRect(lx - 2, yt, r.n * unit + 4, yb - yt); ctx.globalAlpha = 1; }
          for (let k = 0; k < r.n; k++) { const j = r.ps[k]; ctx.fillStyle = hp === j ? th.fg : pc(j); ctx.globalAlpha = hp != null && hp !== j ? .4 : 1; ctx.fillText(r.s[k], lx + k * unit, (yt + yb) / 2 + base); } });
      } else P.rows.forEach(r => { if (!r.n) return; const yt = yT(r.i), yb = yB(r.i); if (yb < pT || yt > yEnd) return; const hg = Math.max(1, yb - yt - g);
        for (let k = 0; k < r.n; k++) { const j = r.ps[k]; ctx.fillStyle = hp === j ? th.fg : pc(j); ctx.globalAlpha = hp != null && hp !== j ? .35 : r === P.pocRow ? 1 : r.va ? .85 : .55; ctx.fillRect(lx + k * unit, yt + g / 2, Math.max(1, unit - (unit >= 3 ? .6 : 0)), hg); } });
      ctx.globalAlpha = 1;
      const rowW = i => { const r = P.rows.find(x => x.i === i); return r ? r.n * unit : 0; };

      // the point of control drawn on from the end of its row, the edges of the value area
      hl(P.poc, lx + P.pocRow.n * unit + 3, sl.x1 - 3, th.tpo, [], .9, 1.2);
      hl(P.vah, lx - 2, lx + lw, th.tpo, [4, 3], .6); hl(P.val, lx - 2, lx + lw, th.tpo, [4, 3], .6);

      // a session that is out of the price window altogether says where it is
      if (P.lo > hi || P.hi < lo) { const up = P.lo > hi, rg = `${fmt(P.lo)}–${fmt(P.hi)}`; font(10); ctx.fillStyle = th.muted;
        ctx.fillText(fitT(up ? [`↑ above · ${rg}`, `↑ ${rg}`, `↑ ${fmt(P.lo)}`, '↑'] : [`↓ below · ${rg}`, `↓ ${rg}`, `↓ ${fmt(P.hi)}`, '↓'], ww - 10), sl.x0 + 6, up ? pT + 12 : yEnd - 6); }

      // the first hour as a bar before the letters with a tick at the open, and a mark at the close (the last price so far)
      const ibx = Math.round(lx - 4) + .5;
      if (P.ib) { ctx.strokeStyle = th.fg; ctx.globalAlpha = .65; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(ibx, Math.max(pT, Y(P.ib.h))); ctx.lineTo(ibx, Math.min(yEnd, Y(P.ib.l)));
        if (P.open > lo && P.open < hi) { ctx.moveTo(ibx - 3, Y(P.open)); ctx.lineTo(ibx + 3, Y(P.open)); } ctx.stroke(); ctx.lineWidth = 1; ctx.globalAlpha = 1; }
      // the first hour's range 1.5 and 2 times over, where the day has not been yet: a tick and its multiple beside the bar
      if (sl.last && o.marks !== false) { font(8); ctx.fillStyle = th.fg; ctx.strokeStyle = th.fg;
        ibMarks(P).forEach(x => { if (x.p <= lo || x.p >= hi) return;
          const y = Math.round(Y(x.p)) + .5; ctx.globalAlpha = .55; ctx.beginPath(); ctx.moveTo(ibx - 3, y); ctx.lineTo(ibx + 10, y); ctx.stroke(); ctx.globalAlpha = .75; ctx.fillText('IB ' + x.m + '×', ibx + 13, y + 3); });
        ctx.globalAlpha = 1; }
      if (P.last > lo && P.last < hi) { const i = Math.floor(Math.round(P.last * 100) / R), x = lx + rowW(i) + 3, y = Y(P.last); ctx.fillStyle = th.fg; ctx.globalAlpha = .9; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 5, y - 3.5); ctx.lineTo(x + 5, y + 3.5); ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1; }

      // marks: a poor high or low (an amber cap, named when there is room), a tail of two rows or more (a bar beside it:
      // selling at the high, buying at the low), single prints named when their band is tall enough
      const top = P.rows[P.rows.length - 1], bot = P.rows[0];
      {      // the session's high and low, written beyond the two ends of the letters where they fit
        font(9); const tH = fmt(P.hi), tL = fmt(P.lo), yH = yT(top.i) - 5, yL = yB(bot.i) + 10;
        ctx.fillStyle = th.fg; ctx.globalAlpha = sl.last ? .8 : .55;
        if (Math.max(ctx.measureText(tH).width, ctx.measureText(tL).width) <= lw + 4) { if (yH - 8 >= pT) ctx.fillText(tH, lx - 2, yH); if (yL <= yEnd - 1) ctx.fillText(tL, lx - 2, yL); }
        ctx.globalAlpha = 1;
      }
      if (o.marks !== false && s.E) {
        font(9);
        [[s.E.high, top, true], [s.E.low, bot, false]].forEach(([e, r, high]) => {
          const wr = r.n * unit, yy = high ? yT(r.i) - 1.5 : yB(r.i) + 1.5;
          if (e.poor) { ctx.strokeStyle = th.amber; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(lx - 2, yy); ctx.lineTo(lx + Math.max(wr, 12) + 2, yy); ctx.stroke(); ctx.lineWidth = 1;
            if (lw - wr - 6 >= ctx.measureText('poor').width) { ctx.fillStyle = th.amber; ctx.fillText('poor', lx + wr + 6, (yT(r.i) + yB(r.i)) / 2 + 3); } }
          else if (e.tail >= 2) { const y1 = high ? yT(r.i) : yT(r.i + e.tail - 1), y2 = high ? yB(r.i - e.tail + 1) : yB(r.i), x = lx + unit + 3.5; ctx.strokeStyle = high ? th.bear : th.bull; ctx.globalAlpha = .8; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x, y1 + 1); ctx.lineTo(x, y2 - 1); ctx.stroke(); ctx.lineWidth = 1; ctx.globalAlpha = 1; }
        });
        s.sing.forEach(q => { const y1 = Y(q.hi), y2 = Y(q.lo), t = 'single'; if (y2 - y1 < 9 || lw - unit - 8 < ctx.measureText(t).width) return; ctx.fillStyle = th.amber; ctx.fillText(t, lx + lw - ctx.measureText(t).width - 2, (y1 + y2) / 2 + 3); });
      }

      // volume at each price, and buying minus selling volume at each price around a middle line
      if (sl.vol && V) { const top = V.pocRow.v, Rv = Math.round(V.row * 100); ctx.fillStyle = th.vp;
        V.rows.forEach(r => { if (!r.v) return; const yb = Y(r.i * Rv / 100), yt = Y((r.i + 1) * Rv / 100); if (yb < pT || yt > yEnd) return; ctx.globalAlpha = r === V.pocRow ? 1 : r.va ? .6 : .3; ctx.fillRect(sl.vol.x0, yt + g / 2, Math.max(1, r.v / top * sl.vol.w), Math.max(1, yb - yt - g)); });
        ctx.globalAlpha = 1; }
      if (sl.del && V && V.delta != null && V.dTop) { const mx = Math.round(sl.del.x0 + sl.del.w / 2) + .5, half = sl.del.w / 2 - 1, Rv = Math.round(V.row * 100);
        V.rows.forEach(r => { if (!r.d) return; const yb = Y(r.i * Rv / 100), yt = Y((r.i + 1) * Rv / 100); if (yb < pT || yt > yEnd) return; const w = Math.max(1, Math.abs(r.d) / V.dTop * half); ctx.fillStyle = r.d > 0 ? th.bull : th.bear; ctx.globalAlpha = .85; ctx.fillRect(r.d > 0 ? mx : mx - w, yt + g / 2, w, Math.max(1, yb - yt - g)); });
        ctx.globalAlpha = .55; ctx.strokeStyle = th.muted; ctx.beginPath(); ctx.moveTo(mx, Math.max(pT, Y(P.hi))); ctx.lineTo(mx, Math.min(yEnd, Y(P.lo))); ctx.stroke(); ctx.globalAlpha = 1; }
      if (sl.last) { const y = Math.max(pT + 9, Y(P.hi) - 7); font(9); ctx.fillStyle = th.muted; ctx.globalAlpha = .85; if (sl.vol && V) ctx.fillText('VOL', sl.vol.x0, y); if (sl.del && V && V.delta != null) ctx.fillText('Δ', sl.del.x0 + sl.del.w / 2 - 3, y); ctx.globalAlpha = 1; }
      ctx.restore();
    });

    // all the shown sessions together: volume at each price, its heaviest row full, its value area stronger
    if (L.comp) {
      const X = composite(model, L.n), cx = L.comp.x0, hc = h && h.part === 'comp';
      ctx.strokeStyle = th.line; ctx.beginPath(); ctx.moveTo(Math.round(cx - 4) + .5, 4); ctx.lineTo(Math.round(cx - 4) + .5, yEnd); ctx.stroke();
      font(12); ctx.fillStyle = th.muted; ctx.fillText(fitT([`all ${L.n}`, 'all'], L.comp.w), cx, 13); font(11); ctx.fillText(fitT(['volume', 'vol'], L.comp.w), cx, 27);
      if (X) { const R = Math.round(X.row * 100), g = Hp * X.row / (hi - lo) >= 3 ? 1 : 0;
        ctx.save(); ctx.beginPath(); ctx.rect(cx - 2, pT, L.comp.w + 4, Hp); ctx.clip();
        if (hc) { const i = Math.floor(Math.round(h.price * 100) / R); band((i + 1) * R / 100, i * R / 100, cx - 2, L.comp.w + 4, th.fg, .1); }
        const nd = X.nodes || { hvn: [], lvn: [] }, heavy = new Set(nd.hvn.map(q => q.i));
        X.rows.forEach(r => { if (!r.v) return; const yb = Y(r.i * R / 100), yt = Y((r.i + 1) * R / 100); if (yb < pT || yt > yEnd) return; const hv = heavy.has(r.i); ctx.fillStyle = r === X.pocRow || hv ? th.vp : th.fg; ctx.globalAlpha = r === X.pocRow ? 1 : hv ? .75 : r.va ? .42 : .2; ctx.fillRect(cx, yt + g / 2, Math.max(1, r.v / X.pocRow.v * L.comp.w), Math.max(1, yb - yt - g)); });
        ctx.globalAlpha = 1;
        nd.lvn.forEach(q => { if (hl(q.p, cx - 2, cx + L.comp.w + 2, th.amber, [], .95) && L.comp.w >= 44) { font(8); ctx.fillStyle = th.amber; const t = 'thin'; ctx.fillText(t, cx + L.comp.w - ctx.measureText(t).width, Y(q.p) - 2); } });
        ctx.restore();
        if (X.poc > lo && X.poc < hi) tags.push({ t: 'cPOC', y: Y(X.poc), col: th.vp, prio: .35 }); }
    }

    // under the plot: the delta of every half hour (one scale for all sessions) with each session's running total as a line
    // on a scale of its own
    if (L.Hd) {
      const y0 = L.yd0, top = y0 + 3, bot = y0 + L.Hd - 3, ym = Math.round((top + bot) / 2) + .5, half = (bot - top) / 2;
      let dmax = 0;
      L.slots.forEach(sl => model.sessions[sl.k].per.forEach(q => { if (q.d != null) dmax = Math.max(dmax, Math.abs(q.d)); }));
      ctx.strokeStyle = th.line; ctx.beginPath(); ctx.moveTo(pL, ym); ctx.lineTo(xAx, ym); ctx.stroke();
      L.slots.forEach(sl => {
        const s = model.sessions[sl.k], st = sl.strip, hp = h && h.k === sl.k && h.j != null ? h.j : null;
        if (s.delta == null || !dmax) { if (!s.vol) return;      // a session with no volume yet (its first minute) has nothing to say
          font(10); ctx.fillStyle = th.muted; ctx.globalAlpha = .75; ctx.fillText(fitT(['no buy / sell split stored', 'no split stored', 'no split'], sl.x1 - sl.x0 - 12), sl.x0 + 6, ym - 5); ctx.globalAlpha = 1; return; }
        if (hp != null) { ctx.fillStyle = th.fg; ctx.globalAlpha = .07; ctx.fillRect(st.x0 + hp * st.col, y0, st.col, L.Hd); ctx.globalAlpha = 1; }
        s.per.forEach(q => { if (!q.d) return; const hg = Math.max(1, Math.abs(q.d) / dmax * half), w = Math.max(1, st.col * .7); ctx.fillStyle = q.d > 0 ? th.bull : th.bear; ctx.globalAlpha = hp === q.j ? 1 : .8; ctx.fillRect(st.x0 + q.j * st.col + (st.col - w) / 2, q.d > 0 ? ym - hg : ym, w, hg); });
        ctx.globalAlpha = 1;
        const cs = s.cvd.filter(x => x != null), cmax = Math.max(0, ...cs), cmin = Math.min(0, ...cs), span = cmax - cmin || 1, yc = c => bot - (c - cmin) / span * (bot - top);
        ctx.strokeStyle = th.fg; ctx.globalAlpha = .75; ctx.lineWidth = 1.2; ctx.beginPath(); let on = false;
        s.per.forEach((q, i) => { const c = s.cvd[i]; if (c == null) return; const x = st.x0 + (q.j + .5) * st.col; if (on) ctx.lineTo(x, yc(c)); else { ctx.moveTo(x, yc(c)); on = true; } });
        ctx.stroke(); ctx.lineWidth = 1; ctx.globalAlpha = 1;
      });
      font(10); ctx.fillStyle = th.muted; ctx.fillText('Δ 30 min', xAx + 6, y0 + 14); ctx.fillText('— total', xAx + 6, y0 + 28);
    }
    // under that: the change of open interest in every half hour as a share of the open interest (one scale for all sessions),
    // up = added, down = taken off, in the colour of the half hour's price change: green up is a long build-up, red up a short
    // build-up, green down short covering, red down long unwinding
    if (L.Ho) {
      const y0 = L.yo0, top = y0 + 3, bot = y0 + L.Ho - 3, ym = Math.round((top + bot) / 2) + .5, half = (bot - top) / 2;
      let omax = 0;
      L.slots.forEach(sl => model.sessions[sl.k].per.forEach(q => { if (q.doi != null && q.oi) omax = Math.max(omax, Math.abs(q.doi) / q.oi); }));
      ctx.strokeStyle = th.line; ctx.beginPath(); ctx.moveTo(pL, ym); ctx.lineTo(xAx, ym); ctx.stroke();
      L.slots.forEach(sl => {
        const s = model.sessions[sl.k], st = sl.strip, hp = h && h.k === sl.k && h.j != null ? h.j : null;
        if (!s.oi || !omax) { if (!s.vol) return;
          font(10); ctx.fillStyle = th.muted; ctx.globalAlpha = .75; ctx.fillText(fitT(['no open interest stored', 'no OI stored', 'no OI'], sl.x1 - sl.x0 - 12), sl.x0 + 6, ym - 4); ctx.globalAlpha = 1; return; }
        if (hp != null) { ctx.fillStyle = th.fg; ctx.globalAlpha = .07; ctx.fillRect(st.x0 + hp * st.col, y0, st.col, L.Ho); ctx.globalAlpha = 1; }
        s.per.forEach(q => { if (!q.doi || !q.oi) return; const hg = Math.max(1, Math.abs(q.doi) / q.oi / omax * half), w = Math.max(1, st.col * .7);
          ctx.fillStyle = q.c > q.o ? th.bull : q.c < q.o ? th.bear : th.muted; ctx.globalAlpha = hp === q.j ? 1 : .8; ctx.fillRect(st.x0 + q.j * st.col + (st.col - w) / 2, q.doi > 0 ? ym - hg : ym, w, hg); });
        ctx.globalAlpha = 1;
      });
      font(10); ctx.fillStyle = th.muted; ctx.fillText(fitT(['OI 30 min', 'OI'], axW - 8), xAx + 6, y0 + 13); ctx.fillText(fitT(['colour = price', 'by price'], axW - 8), xAx + 6, y0 + 26);
    }
    // the times of the half hours under the split session
    if (tSlot.split) { const sp = tSlot.split; font(10); ctx.fillStyle = th.muted; let right = -1e9;
      for (let j = 0; j < COLS; j += 2) { const t = hhmm(j * TP.PERIOD), w = ctx.measureText(t).width, x = j ? sp.x0 + (j + .5) * sp.col - w / 2 : sp.x0; if (x < right + 8 || x + w > sp.x0 + sp.w + 14) continue; ctx.fillText(t, x, L.yt); right = x + w; } }

    // five lines of numbers under every session, each in the longest wording its width has room for
    font(10);
    L.slots.forEach(sl => {
      const s = model.sessions[sl.k], P = s.P, st = s.st, w = sl.x1 - sl.x0 - 10, x = sl.x0 + 6, f0 = p => fmt(p, shortDp(s.row)), rf = (st.rf > 0 ? '+' : st.rf < 0 ? '−' : '') + Math.abs(st.rf);
      const ibT = st.ib == null ? '' : ` · IB ${fmt(st.ib)}`, vp = s.V ? ` · VPOC ${fmt(s.V.poc)}` : '', dT = s.delta == null ? '' : ` · Δ ${signed(s.delta, K)}`;
      const lines = [
        [`range ${fmt(st.range)}${ibT}`, `R ${fmt(st.range)}${ibT}`, `range ${fmt(st.range)}`, `R ${f0(st.range)}`],
        [`VA ${fmt(P.val)}–${fmt(P.vah)}`, `VA ${f0(P.val)}–${f0(P.vah)}`, `${f0(P.val)}–${f0(P.vah)}`],
        [`POC ${fmt(P.poc)}${vp}`, `POC ${fmt(P.poc)}`, `POC ${f0(P.poc)}`],
        [`TPO ${st.above}↑ ${st.below}↓ · RF ${rf}`, `TPO ${st.above}↑ ${st.below}↓`, `${st.above}↑ ${st.below}↓`],
        [`vol ${K(s.vol)}${dT}`, s.delta == null ? `vol ${K(s.vol)}` : `Δ ${signed(s.delta, K)}`, `v ${K(s.vol)}`],
      ];
      ctx.fillStyle = sl.last ? th.fg : th.muted; ctx.globalAlpha = sl.last ? .85 : 1;
      lines.forEach((v, i) => ctx.fillText(fitT(v, w), x, L.ys0 + 10 + i * 13));
      ctx.globalAlpha = 1;
    });

    // the price scale: the last price, the last session's levels, the price under the pointer; a lesser tag gives way
    font(big ? 12 : 11);
    [['POC', T.P.poc, 1], ['VAH', T.P.vah, .9], ['VAL', T.P.val, .9]].forEach(([n, p, pr]) => { if (p > lo && p < hi) tags.push({ t: lab(n, p), y: Y(p), col: th.tpo, prio: pr }); });
    if (px > lo && px < hi) tags.push({ t: fmt(px), y: Y(px), col: th.fg, prio: 3, fill: true });
    if (h && h.price != null) { const y = Math.round(o.hover.y) + .5; ctx.strokeStyle = th.fg; ctx.globalAlpha = .3; ctx.beginPath(); ctx.moveTo(pL, y); ctx.lineTo(xAx, y); ctx.stroke(); ctx.globalAlpha = 1; tags.push({ t: fmt(h.price), y: o.hover.y, col: th.muted, prio: 2.5, fill: true }); }
    const placed = [];
    tags.slice().sort((a, b) => b.prio - a.prio).forEach(t => { if (t.y < pT - 2 || t.y > yEnd + 2 || placed.some(q => Math.abs(q.y - t.y) < 13)) return; placed.push(t); });
    ctx.save(); ctx.beginPath(); ctx.rect(xAx, 0, axW, H); ctx.clip();
    placed.forEach(t => { const tw = ctx.measureText(t.t).width + 8;
      if (t.fill) { ctx.fillStyle = t.col; ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(xAx + 2, t.y - 7, t.prio === 3 ? axW - 4 : tw, 14, 3); else ctx.rect(xAx + 2, t.y - 7, tw, 14); ctx.fill(); ctx.fillStyle = th.bg; }
      else ctx.fillStyle = t.col;
      ctx.fillText(t.t, xAx + 6, t.y + 4); });
    ctx.restore();
  }

  root.ScanTPOChart = { build, composite, fit, layout, hit, describe, read, refs, ibMarks, zoom, pan, draw, shortDay, longDay, shortDp, LETTER_MIN };
})(typeof globalThis !== 'undefined' ? globalThis : this);
