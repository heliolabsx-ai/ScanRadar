import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const here = path.dirname(fileURLToPath(import.meta.url));
(0, eval)(readFileSync(path.join(here, '../../web/tpo.js'), 'utf8'));
(0, eval)(readFileSync(path.join(here, '../../web/tpo-chart.js'), 'utf8'));
const C = globalThis.ScanTPOChart;

// One-minute bars at a price near 1,300, where a row is ₹1: every minute from m0 to m1 trades the whole l..h range.
const fill = (m0, m1, l, h, d) => { const out = []; for (let m = m0; m <= m1; m++) out.push({ m, o: l, h, l, c: h, v: 10, d: d || 0 }); return out; };
const D1 = { day: '2026-12-22', mins: fill(0, 374, 1300, 1310, 2) };
const D2 = { day: '2026-12-23', mins: fill(0, 374, 1320, 1330, -1) };
const D3 = { day: '2026-12-24', mins: [...fill(0, 59, 1322, 1326, 3), ...fill(60, 100, 1324, 1329, 1)] };
const VIEW = { n: 3, split: 1, vol: 1, delta: 1, marks: 1, naked: 1 };

test('build: one entry a session, oldest first, with its letters, volume, half hours, counts and kind of day', () => {
  const M = C.build([D1, D2, D3]);
  assert.deepEqual(M.sessions.map(s => s.day), ['2026-12-22', '2026-12-23', '2026-12-24']);
  const T = M.sessions[2];
  assert.equal(T.row, 1); assert.equal(T.P.lo, 1322); assert.equal(T.P.hi, 1329);
  assert.equal(T.per.length, 4); assert.equal(T.st.ib, 4); assert.equal(T.st.extUp, 3);
  assert.deepEqual(T.type, { type: 'variation', dir: 'up' });
  assert.equal(T.vol, 1010); assert.equal(T.delta, 60 * 3 + 41);
  assert.deepEqual(T.cvd, [90, 180, 210, 221]);
  assert.equal(M.mul, 1);
});

test('build: a session without bars is left out, and one without a stored split has no delta', () => {
  const M = C.build([{ day: '2026-12-21', mins: [] }, { day: '2026-12-22', mins: fill(0, 100, 1300, 1310) }]);
  assert.deepEqual(M.sessions.map(s => s.day), ['2026-12-22']);
  assert.equal(M.sessions[0].delta, null); assert.deepEqual(M.sessions[0].cvd, [null, null, null, null]);
  assert.deepEqual(C.build([]).sessions, []);
});

test('build: the points of control no later session has traded at, the last session left out', () => {
  const M = C.build([D1, D2, D3]);
  assert.equal(M.sessions[0].P.poc, 1305.5); assert.equal(M.sessions[1].P.poc, 1325.5);
  assert.deepEqual(M.naked, [{ k: 0, day: '2026-12-22', poc: 1305.5 }]);      // 1,325.50 was traded on the 24th
});

test('build: rows two or five times the usual height', () => {
  const M = C.build([D1, D3], { mul: 2 });
  assert.equal(M.mul, 2); assert.deepEqual(M.sessions.map(s => s.row), [2, 2]);
  assert.equal(M.sessions[1].P.rows.length, 4);      // 1,322 to 1,329 in rows of 2
});

test('fit: every shown session when its rows are then tall enough for letters', () => {
  const M = C.build([D2, D3]);      // 1,320 to 1,330, three rows of room either side (the high and the low are written there)
  assert.deepEqual(C.fit(M, 2, 16 * 7.4 + 1), { lo: 1317, hi: 1333, all: true });
  assert.deepEqual(C.fit(M, 5, 400), { lo: 1317, hi: 1333, all: true });
});

test('fit: else the last session whole, with as much of the one before as letters allow', () => {
  const M = C.build([D1, D3]);      // 1,300-1,310 and 1,322-1,329: 35 rows with the padding
  assert.deepEqual(C.fit(M, 2, 400), { lo: 1297, hi: 1332, all: true });
  const v = C.fit(M, 2, 20 * 7.4);      // letters for 20 rows: the last session (1,319 to 1,332 padded) stays inside
  assert.ok(Math.abs(v.hi - v.lo - 20) < 1e-9); assert.ok(v.lo <= 1319 && v.hi >= 1332 - 1e-9); assert.equal(v.all, undefined);
  assert.deepEqual(C.fit(M, 2, 5 * 7.4), { lo: 1319, hi: 1332 });      // not even the last session fits in letters: it is shown whole
  assert.deepEqual(C.fit(M, 2, 5 * 7.4, true), { lo: 1297, hi: 1332, all: true });      // asked for everything
  assert.equal(C.fit(C.build([]), 3, 400), null);
});

test('layout: the shown sessions share the width, the last one wider when it is split into half hours', () => {
  const M = C.build([D1, D2, D3]), L = C.layout(M, 900, 640, VIEW);
  assert.equal(L.slots.length, 3); assert.deepEqual(L.slots.map(s => s.k), [0, 1, 2]);
  assert.equal(L.slots[0].x0, L.pL); assert.ok(Math.abs(L.slots[2].x1 - (900 - L.axW)) < 1e-6);
  const w = L.slots.map(s => s.x1 - s.x0);
  assert.ok(Math.abs(w[0] - w[1]) < 1e-6); assert.ok(w[2] > w[0] * 1.5);
  assert.ok(L.slots[2].split && L.slots[2].split.col >= 7); assert.equal(L.slots[0].split, null);
  L.slots.forEach(s => { assert.ok(s.let.w >= 60); assert.ok(s.vol && s.del); assert.ok(s.let.x0 + s.let.w <= s.vol.x0 + 1e-6); assert.ok(s.vol.x0 + s.vol.w <= s.del.x0 + 1e-6); assert.ok(s.del.x0 + s.del.w <= s.x1 + 1e-6); });
  assert.ok(L.Hp > 300); assert.ok(L.lo < 1322 && L.hi > 1329);
});

test('layout: letters come first: a narrow session gives up its delta column, then its volume column', () => {
  const M = C.build([D1, D2, D3]), L = C.layout(M, 430, 640, VIEW);
  assert.equal(L.slots[0].del, null);
  L.slots.forEach(s => assert.ok(s.let.w >= 44, 'letters keep their room'));
  const N = C.layout(M, 300, 640, VIEW);
  assert.equal(N.slots[0].vol, null); assert.equal(N.slots[0].del, null);
});

test('layout: fewer stored sessions than asked for are all shown, and the switches take their columns away', () => {
  const M = C.build([D2, D3]), L = C.layout(M, 900, 640, { ...VIEW, n: 5, split: 0, vol: 0, delta: 0 });
  assert.equal(L.slots.length, 2); assert.equal(L.slots[1].split, null); assert.equal(L.slots[1].vol, null); assert.equal(L.slots[1].del, null);
  assert.equal(L.Hd, 0);
  assert.equal(C.layout(C.build([]), 900, 640, VIEW).slots.length, 0);
});

test('layout: letters when a row is tall enough, blocks when it is not, and a price window of its own when given', () => {
  const M = C.build([D1, D2, D3]);
  assert.equal(C.layout(M, 900, 640, VIEW).slots[2].mode, 'letters');
  const Z = C.layout(M, 900, 640, { ...VIEW, lo: 1200, hi: 1400 });
  assert.equal(Z.lo, 1200); assert.equal(Z.hi, 1400); assert.equal(Z.slots[2].mode, 'blocks');
});

test('hit: what is under a point: the session, the column, the price, the half hour', () => {
  const M = C.build([D1, D2, D3]), L = C.layout(M, 900, 640, VIEW), s = L.slots[2], y = L.pT + L.Hp / 2;
  const a = C.hit(L, s.split.x0 + s.split.col * 3.5, y);
  assert.equal(a.k, 2); assert.equal(a.part, 'split'); assert.equal(a.j, 3); assert.ok(Math.abs(a.price - (L.lo + L.hi) / 2) < 1e-6);
  assert.equal(C.hit(L, s.let.x0 + 5, y).part, 'letters'); assert.equal(C.hit(L, s.vol.x0 + 2, y).part, 'vol'); assert.equal(C.hit(L, s.del.x0 + 2, y).part, 'delta');
  const p = C.hit(L, s.strip.x0 + s.strip.col * 1.5, L.yd0 + 10);
  assert.equal(p.part, 'pane'); assert.equal(p.j, 1); assert.equal(p.price, null);
  assert.equal(C.hit(L, L.slots[0].x0 + 30, y).k, 0);
  assert.equal(C.hit(L, 900 - 5, y), null); assert.equal(C.hit(L, 100, 5), null);
});

test('read: the last session in words', () => {
  const M = C.build([D1, D2, D3]), R = C.read(M, x => x.toFixed(2)), of = k => (R.find(r => r.k === k) || {}).v;
  assert.equal(of('day type so far'), 'normal variation ↑');
  assert.equal(of('open'), "inside yesterday's value");
  assert.equal(of('first hour'), '4.00');
  assert.equal(of('beyond it'), '↑ 3.00 (0.8×) by C');
  assert.equal(of('value vs yesterday'), "inside yesterday's");
  assert.equal(of('single prints'), 'none');
  assert.equal(of('untouched POCs'), '22 Dec 1305.50 ↓');
  assert.ok(/^\d+ \/ \d+$/.test(of('letters above / below POC')));
  assert.equal(of('rotation factor'), '+2');
});

test('read: before the first hour is over, and with no session before', () => {
  const M = C.build([{ day: '2026-12-24', mins: fill(0, 20, 1322, 1326) }]), R = C.read(M, x => x.toFixed(2)), of = k => (R.find(r => r.k === k) || {}).v;
  assert.equal(of('day type so far'), 'first hour not over'); assert.equal(of('first hour'), '4.00 so far');
  assert.equal(of('open'), undefined); assert.equal(of('beyond it'), undefined); assert.equal(of('untouched POCs'), undefined);
  assert.deepEqual(C.read(C.build([]), String), []);
});

test('describe: the row or the half hour under the pointer, in words', () => {
  const M = C.build([D1, D2, D3]), L = C.layout(M, 900, 640, VIEW), s = L.slots[2], f = x => x.toFixed(2), K = x => String(Math.round(x));
  const yOf = p => L.pT + (L.hi - p) / (L.hi - L.lo) * L.Hp;
  assert.equal(C.describe(M, L, C.hit(L, s.let.x0 + 5, yOf(1325.5)), f, K), '24 Dec · 1325.00–1326.00 · 4 TPO ABCD · vol 188 · Δ +43');
  assert.equal(C.describe(M, L, C.hit(L, s.split.x0 + s.split.col * 2.5, yOf(1325.5)), f, K), '24 Dec · C 10:15–10:45 · H 1329.00  L 1324.00 · vol 300 · Δ +30');
  assert.equal(C.describe(M, L, null, f, K), '');
});

test('zoom and pan: the price window grows or shrinks around a price and moves by a distance, within limits', () => {
  assert.deepEqual(C.zoom({ lo: 100, hi: 200 }, 0.5, 150, 1, 1000), { lo: 125, hi: 175 });
  assert.deepEqual(C.zoom({ lo: 100, hi: 200 }, 2, 100, 1, 1000), { lo: 100, hi: 300 });
  assert.deepEqual(C.zoom({ lo: 100, hi: 200 }, 0.01, 150, 1, 1000), { lo: 100, hi: 200 });      // under six rows: refused
  assert.deepEqual(C.zoom({ lo: 100, hi: 200 }, 20, 150, 1, 1000), { lo: 100, hi: 200 });      // over the limit: refused
  assert.deepEqual(C.pan({ lo: 100, hi: 200 }, -10), { lo: 90, hi: 190 });
});

// ---- the last session as it developed, and all the shown sessions together ----
test('build: the last session carries its point of control and value area as they stood after each half hour', () => {
  const M = C.build([D1, D2, D3]), T = M.sessions[2];
  assert.deepEqual(T.dev.map(d => d.j), [0, 1, 2, 3]);
  assert.deepEqual([T.dev[0].poc, T.dev[0].val, T.dev[0].vah], [1324.5, 1322, 1327]);      // after A: five rows of one letter
  assert.deepEqual([T.dev[3].poc, T.dev[3].val, T.dev[3].vah], [T.P.poc, T.P.val, T.P.vah]);      // after the last one: the session's own
  assert.equal(M.sessions[0].dev, undefined); assert.equal(M.sessions[1].dev, undefined);
});

test('composite: the volume at each price of the last n sessions together, on the rows of the last one', () => {
  const M = C.build([D1, D2, D3]), X = C.composite(M, 2);
  assert.equal(X.n, 2); assert.equal(X.total, 3750 + 1010); assert.equal(X.row, 1);
  assert.equal(X.rows[0].p, 1320); assert.equal(X.rows[X.rows.length - 1].p, 1330);
  assert.equal(X.poc, 1325.5);      // the 23rd spread evenly, the 24th on top of it
  assert.equal(C.composite(M, 9).n, 3); assert.equal(C.composite(M, 9).total, 3750 * 2 + 1010);
  assert.equal(C.composite(C.build([]), 3), null);
});

test('layout: a column for all the sessions together when it is asked for and the plot is wide enough', () => {
  const M = C.build([D1, D2, D3]), L = C.layout(M, 900, 640, { ...VIEW, comp: 1 });
  assert.ok(L.comp && L.comp.w >= 36); assert.ok(L.slots[2].x1 <= L.comp.x0); assert.ok(Math.abs(L.comp.x0 + L.comp.w + 4 - (900 - L.axW)) < 1e-6);
  assert.equal(C.layout(M, 430, 640, { ...VIEW, comp: 1 }).comp, null);
  assert.equal(C.layout(M, 900, 640, VIEW).comp, null);
  assert.equal(C.layout(C.build([D3]), 900, 640, { ...VIEW, comp: 1 }).comp, null);      // one session alone has its own volume column
  const h = C.hit(L, L.comp.x0 + 5, L.pT + 50);
  assert.equal(h.part, 'comp'); assert.equal(h.k, null); assert.ok(h.price > L.lo && h.price < L.hi);
});

test('layout: every session that draws letters draws them in one size, the smallest any of them needs', () => {
  const M = C.build([D1, D2, D3]), L = C.layout(M, 560, 640, VIEW), fs = L.slots.filter(s => s.mode === 'letters').map(s => s.fs);
  assert.equal(fs.length, 3); assert.equal(new Set(fs).size, 1); assert.ok(fs[0] < 9.5 && fs[0] >= 6.5);      // thirteen letters wide in a narrow session
  L.slots.forEach(s => assert.ok(Math.abs(s.cell - s.fs * 0.6) < 1e-9));
});

test('describe: a row of all the sessions together', () => {
  const M = C.build([D1, D2, D3]), L = C.layout(M, 900, 640, { ...VIEW, comp: 1 }), yOf = p => L.pT + (L.hi - p) / (L.hi - L.lo) * L.Hp;
  assert.equal(C.describe(M, L, C.hit(L, L.comp.x0 + 5, yOf(1305.5)), x => x.toFixed(2), x => String(Math.round(x))), '3 sessions · 1305.00–1306.00 · vol 341');
});

// ---- one price grid for the whole chart ----
test('build: every session is on the rows of the last one, whatever its own price', () => {
  const far = { day: '2026-12-21', mins: fill(0, 374, 2900, 2920, 0) };
  assert.equal(globalThis.ScanTPO.rowSize(2900), 2);      // by itself it would be in rows of ₹2
  const M = C.build([far, D3]);
  assert.deepEqual(M.sessions.map(s => s.row), [1, 1]);
  assert.equal(M.sessions[0].P.row, 1); assert.equal(M.sessions[0].P.rows.length, 21); assert.equal(M.sessions[0].V.row, 1);
  assert.deepEqual(C.build([far, D3], { mul: 2 }).sessions.map(s => s.row), [2, 2]);
  assert.deepEqual(C.build([D3, far]).sessions.map(s => s.row), [2, 2]);      // the last session decides
});

test('layout: the sessions before the last one are drawn alike: blocks for all of them when one has no room for letters', () => {
  const short = { day: '2026-12-23', mins: fill(0, 100, 1322, 1326, 1) };      // four half hours: four letters at most in a row
  const M = C.build([D1, short, D3]), L = C.layout(M, 232, 640, { n: 3 });
  assert.deepEqual(L.slots.map(s => s.mode), ['blocks', 'blocks', 'letters']);      // alone, the middle one would have room for its four letters
  assert.equal(L.slots[0].cell, L.slots[1].cell); assert.equal(L.slots[0].fs, 0); assert.equal(L.slots[1].fs, 0);
  const wide = C.layout(M, 900, 640, { n: 3 });
  assert.deepEqual(wide.slots.map(s => s.mode), ['letters', 'letters', 'letters']);
});

// ---- a five-digit price: the price scale is wide enough for it, and the fitted window still draws letters ----
const fillAt = (m0, m1, l, h) => { const out = []; for (let m = m0; m <= m1; m++) out.push({ m, o: l, h, l, c: h, v: 10, d: 1 }); return out; };
const H1 = { day: '2026-12-17', mins: fillAt(0, 374, 30000, 31500) };
const H2 = { day: '2026-12-18', mins: [...fillAt(0, 59, 31700, 32255), ...fillAt(60, 374, 31600, 32000)] };

test('layout: the price scale is as wide as the prices need', () => {
  const M = C.build([H1, H2]);
  assert.ok(C.layout(M, 621, 650, VIEW).axW >= 9 * 6.6 + 8);      // "32,255.00" at 11 px
  assert.equal(C.layout(C.build([D1, D2, D3]), 621, 650, VIEW).axW, 62);      // "1,330.00" fits the usual one
  assert.equal(C.layout(C.build([D1, D2, D3]), 900, 650, VIEW).axW, 80);
  const lakh = C.build([{ day: '2026-12-18', mins: fillAt(0, 374, 131000, 131900) }]);
  assert.ok(C.layout(lakh, 621, 650, VIEW).axW >= 11 * 6.6 + 8);      // "1,31,900.00"
});

test('layout: a window fitted to the smallest row that takes letters draws letters', () => {
  const M = C.build([H1, H2]), L = C.layout(M, 900, 650, { ...VIEW, n: 2 });
  assert.equal(L.all, false); assert.ok(Math.abs(L.slots[1].rh - C.LETTER_MIN) < 1e-6);      // the rows are exactly as tall as letters need
  assert.equal(L.slots[1].mode, 'letters');
});

// ---- fixes after the review of 28 Dec 2026 ----
const of = (M, k) => (C.read(M, x => x.toFixed(2)).find(r => r.k === k) || {}).v;
// first hour 1,300-1,310, then up to 1,314.50 in C and down to 1,296 in E
const BOTH = { day: '2026-12-24', mins: [...fill(0, 59, 1300, 1310), ...fill(60, 120, 1304, 1314.5), ...fill(121, 200, 1296, 1306), ...fill(201, 201, 1304, 1305)] };

test('build: the kind of day does not change with the height of a row on the screen', () => {
  const t1 = C.build([BOTH]).sessions[0].type;
  assert.deepEqual(t1, { type: 'neutral', dir: null });
  assert.deepEqual(C.build([BOTH], { mul: 2 }).sessions[0].type, t1); assert.deepEqual(C.build([BOTH], { mul: 5 }).sessions[0].type, t1);
});

test('read: how far the day went beyond its first hour is said at any row height, and also when it is under one row', () => {
  assert.equal(of(C.build([BOTH]), 'beyond it'), '↑ 4.50 (0.5×) by C · ↓ 4.00 (0.4×) by E');
  assert.equal(of(C.build([BOTH], { mul: 5 }), 'beyond it'), '↑ 4.50 (0.5×) by C · ↓ 4.00 (0.4×) by E');
  const small = C.build([{ day: '2026-12-24', mins: [...fill(0, 59, 1300, 1310), ...fill(60, 100, 1304, 1310.4)] }]);
  assert.equal(of(small, 'day type so far'), 'normal'); assert.equal(of(small, 'beyond it'), '↑ 0.40, under one row');
  const none = C.build([{ day: '2026-12-24', mins: [...fill(0, 59, 1300, 1310), ...fill(60, 100, 1304, 1308)] }]);
  assert.equal(of(none, 'beyond it'), 'not so far');
});

test('read: bars that begin after the first hour, or part of the way into it, are said to', () => {
  const late = C.build([{ day: '2026-12-24', mins: fill(70, 300, 1322, 1326) }]);
  assert.equal(of(late, 'day type so far'), 'first hour not stored'); assert.equal(of(late, 'first hour'), undefined); assert.equal(of(late, 'beyond it'), undefined);
  const part = C.build([{ day: '2026-12-24', mins: [...fill(25, 59, 1322, 1326), ...fill(60, 100, 1324, 1329)] }]);
  assert.equal(of(part, 'first hour'), '4.00 · bars from 09:40');
  assert.equal(of(C.build([D3]), 'first hour'), '4.00');
});

test('build: a point of control is touched by a later session that trades in its row, short of its middle or not', () => {
  // the 22nd: its point of control is the row 1,305-1,306; the 24th trades down to 1,305.80, inside that row and above its middle
  assert.deepEqual(C.build([D1, { day: '2026-12-24', mins: fill(0, 100, 1305.8, 1312) }]).naked, []);
  assert.deepEqual(C.build([D1, { day: '2026-12-24', mins: fill(0, 100, 1306, 1312) }]).naked, [{ k: 0, day: '2026-12-22', poc: 1305.5 }]);      // 1,306 is the next row
});

test('the short form of a price keeps the decimals its row needs', () => {
  assert.equal(C.shortDp(25), 0); assert.equal(C.shortDp(1), 0); assert.equal(C.shortDp(2.5), 1); assert.equal(C.shortDp(0.5), 1);
  assert.equal(C.shortDp(0.2), 1); assert.equal(C.shortDp(0.25), 2); assert.equal(C.shortDp(0.05), 2);
});

test('fit: when more than half of the shown sessions would be out of sight, every session is shown whole', () => {
  // two sessions far above the last one (1,322-1,329): a window for letters would hold the last session alone
  const F1 = { day: '2026-12-21', mins: fill(0, 374, 1400, 1410) }, F2 = { day: '2026-12-22', mins: fill(0, 374, 1405, 1415) };
  assert.deepEqual(C.fit(C.build([F1, F2, D3]), 3, 20 * 7.4), { lo: 1319, hi: 1418, all: true });
  // one of two out of sight is not more than half: the last session keeps its letters, as before
  const v = C.fit(C.build([D1, D3]), 2, 20 * 7.4);
  assert.equal(v.all, undefined); assert.ok(Math.abs(v.hi - v.lo - 20) < 1e-9);
});

test('read: an extension that is a small part of the first hour is said as under a tenth of it, never as 0.0', () => {
  const M = C.build([{ day: '2026-12-24', mins: [...fill(0, 59, 1300, 1340), ...fill(60, 100, 1310, 1341.5)] }]);
  assert.equal(of(M, 'beyond it'), '↑ 1.50 (<0.1×) by C');
});

// ---- a steady row height: the page can hand build() the stock's row for the month ----
test('build: a given base row is used for every session in place of the last session\'s own', () => {
  const nat = C.build([D1, D2, D3]);
  assert.equal(nat.sessions[2].row, 1);                                   // near 1,300 the row of the day's own first price is ₹1
  const M = C.build([D1, D2, D3], { base: 2 });
  assert.deepEqual(M.sessions.map(s => s.row), [2, 2, 2]);
  assert.deepEqual(M.sessions.map(s => s.base), [2, 2, 2]);
  assert.equal(M.sessions[0].P.row, 2);
  assert.equal(M.sessions[0].P.rows.length, 6);                           // 1,300–1,310 in ₹2 rows: 1,300 … 1,310
  // the row buttons multiply the given base
  const M2 = C.build([D1, D2, D3], { base: 2, mul: 5 });
  assert.deepEqual(M2.sessions.map(s => s.row), [10, 10, 10]);
  assert.deepEqual(M2.sessions.map(s => s.base), [2, 2, 2]);
  // no base, or 0: as before
  assert.deepEqual(C.build([D1, D2, D3], { base: 0 }).sessions.map(s => s.row), [1, 1, 1]);
});

// ---- the fuller read: how a session opened, who is in control, the shape, what earlier sessions left open, reference prices, OI ----
const HH = list => [].concat(...list.map(([l, h], j) => fill(j * 30, j * 30 + 29, l, h)));      // half hours given as [low, high]
const withOI = (mins, a, b) => mins.map((x, k) => ({ ...x, oi: k ? b : a }));      // the open interest of the first bar, then of every other

test('build: a session carries how it opened, who is in control, its shape, its VWAP and its change of open interest', () => {
  const s = C.build([{ day: '2026-12-24', mins: withOI(fill(0, 374, 1300, 1310), 100000, 101000) }]).sessions[0];
  assert.deepEqual(s.ot, { type: 'drive', dir: 'up', done: true });
  assert.deepEqual(s.otf, { dir: null, n: 0, from: null });
  assert.deepEqual(s.shape, { type: 'D' });
  assert.ok(Math.abs(s.vwap - 1306.6667) < 1e-3);
  assert.deepEqual(s.oi, { d: 1000, pct: 1, label: 'long-buildup' });
  assert.equal(C.build([D1]).sessions[0].oi, null);      // no open interest stored
});

test('build: the shape does not change with the height of a row on the screen', () => {
  const day = { day: '2026-12-24', mins: HH([[1300, 1310], [1306, 1310], [1306, 1310], [1306, 1310], [1306, 1310], [1306, 1310]]) };
  assert.deepEqual(C.build([day]).sessions[0].shape, { type: 'P' });
  assert.deepEqual(C.build([day], { mul: 5 }).sessions[0].shape, { type: 'P' });
});

test('build: what earlier sessions left open: a poor high or low no later session has traded through', () => {
  assert.deepEqual(C.build([D1, D2, D3]).left, [
    { kind: 'poor-low', k: 0, day: '2026-12-22', p: 1300 },      // its poor high at 1,310 was passed on the 23rd
    { kind: 'poor-high', k: 1, day: '2026-12-23', p: 1330 },      // the 24th stopped at 1,329
    { kind: 'poor-low', k: 1, day: '2026-12-23', p: 1320 },
  ]);
  assert.deepEqual(C.build([D3]).left, []);
});

test('build: single prints of an earlier session stay open in the rows no later session has traded', () => {
  const S1 = { day: '2026-12-22', mins: HH([[1300, 1304], [1300, 1304], [1300, 1304], [1300, 1312], [1310, 1314], [1310, 1314], [1310, 1314]]) };
  const left = later => C.build([S1, { day: '2026-12-23', mins: later }]).left.filter(x => x.kind === 'single');
  assert.deepEqual(left(fill(0, 100, 1307, 1320)), [{ kind: 'single', k: 0, day: '2026-12-22', lo: 1305, hi: 1307, p: 1306 }]);
  assert.deepEqual(left(fill(0, 100, 1300, 1320)), []);
  assert.deepEqual(left(fill(0, 100, 1320, 1330)).map(x => [x.lo, x.hi]), [[1305, 1310]]);
  assert.deepEqual(left(fill(0, 100, 1307, 1307.5)).map(x => [x.lo, x.hi]), [[1305, 1307], [1308, 1310]]);
});

test('composite: carries the heavy and the thin prices of the sessions together', () => {
  const X = C.composite(C.build([D1, D2, D3]), 3);
  assert.deepEqual(X.nodes.hvn.map(x => x.p), [1300.5, 1325.5]);
  assert.deepEqual(X.nodes.lvn.map(x => x.p), [1312.5]);
});

test('refs: the profile\'s reference prices above and below the last price, the nearest first, with the distance', () => {
  const R = C.refs(C.build([D1, D2, D3]), 3);
  assert.equal(R.last, 1329);
  assert.deepEqual(R.above.map(x => [x.t, x.p]), [['poor H 23 Dec', 1330], ['IB ×2', 1330]]);      // ×1.5 (1,328) was reached
  assert.deepEqual(R.below.map(x => [x.t, x.p]), [['heavy vol', 1325.5], ['poor L 23 Dec', 1320], ['IB ×1.5', 1320], ['IB ×2', 1318], ['thin vol', 1312.5]]);
  assert.equal(R.above[0].pct, 0.08); assert.equal(R.below[1].pct, 0.68);
  assert.deepEqual(R.more, { above: 0, below: 3 });      // nPOC 22 Dec, heavy vol 1,300.50 and poor L 22 Dec lie further down
  assert.equal(R.above[0].tip, 'poor high of 23 Dec, not traded through since');
  assert.deepEqual(C.refs(C.build([]), 3), { last: null, above: [], below: [], more: { above: 0, below: 0 } });
});

test('refs: the first-hour multiples wait for the first hour, and balance has its two ends', () => {
  const early = C.refs(C.build([{ day: '2026-12-24', mins: fill(0, 40, 1322, 1326) }]), 1);
  assert.deepEqual(early.above.concat(early.below).filter(x => /^IB/.test(x.t)), []);
  const X1 = { day: '2026-12-22', mins: fill(0, 374, 1300, 1310) }, X2 = { day: '2026-12-23', mins: fill(0, 374, 1302, 1312) }, X3 = { day: '2026-12-24', mins: fill(0, 100, 1304, 1306) };
  const R = C.refs(C.build([X1, X2, X3]), 3), all = R.above.concat(R.below).map(x => [x.t, x.p]);
  assert.ok(all.some(([t, p]) => t === 'balance high' && p === 1312), JSON.stringify(all));
  assert.ok(all.some(([t, p]) => t === 'balance low' && p === 1301), JSON.stringify(all));
});

test('read: how the session opened, who is in control, the shape, the VWAP and the open interest, in words', () => {
  const up = { day: '2026-12-24', mins: withOI(HH([[1300, 1310], [1304, 1312], [1306, 1314], [1308, 1316], [1310, 1318], [1312, 1320]]), 100000, 101000) };
  let R = C.read(C.build([D1, up]), x => x.toFixed(2)), of = k => (R.find(r => r.k === k) || {}).v;
  assert.equal(of('opening'), 'drive up');
  assert.equal(of('in control'), 'buyers · no lower low for 5 half hours, since A');
  assert.equal(of('shape'), 'D · balanced');
  assert.equal(of('VWAP'), '1312.22 · price above it');
  assert.equal(of('OI on the day'), '+1.00 % · long build-up');
  assert.equal(of('balance'), undefined);
  const p = { day: '2026-12-24', mins: HH([[1300, 1310], [1306, 1310], [1306, 1310], [1306, 1310], [1306, 1310], [1306, 1310]]) };
  R = C.read(C.build([D1, p]), x => x.toFixed(2));
  assert.equal(of('shape'), 'P · wide at the top, thin below');
  assert.equal(of('in control'), 'neither side · the half hours overlap');
  assert.equal(of('OI on the day'), undefined);
  // twenty minutes in: the opening is named, and can still change; the shape waits for two hours
  R = C.read(C.build([{ day: '2026-12-24', mins: fill(0, 19, 1322, 1326) }]), x => x.toFixed(2));
  assert.equal(of('opening'), 'drive up · so far'); assert.equal(of('shape'), undefined); assert.equal(of('in control'), undefined);
});

test('read: sessions whose value has overlapped are said as balance, with where the price is', () => {
  const X1 = { day: '2026-12-22', mins: fill(0, 374, 1300, 1310) }, X2 = { day: '2026-12-23', mins: fill(0, 374, 1302, 1312) }, X3 = { day: '2026-12-24', mins: fill(0, 100, 1304, 1314) };
  const R = C.read(C.build([X1, X2, X3]), x => x.toFixed(2));
  assert.equal((R.find(r => r.k === 'balance') || {}).v, '2 sessions overlap: 1301.00–1312.00, price above it');
});

test('layout: an open-interest strip under the delta of the half hours, when asked for and a shown session has open interest', () => {
  const oiDay = { day: '2026-12-24', mins: withOI(D3.mins, 100000, 101000) }, on = { ...VIEW, oi: 1 };
  const A = C.layout(C.build([D1, D2, D3]), 900, 640, on), B = C.layout(C.build([D1, D2, oiDay]), 900, 640, on), Z = C.layout(C.build([D1, D2, oiDay]), 900, 640, VIEW);
  assert.equal(A.Ho, 0); assert.equal(Z.Ho, 0);
  assert.equal(B.Ho, 34); assert.equal(B.yo0, B.yd0 + B.Hd + 4);
  assert.equal(B.Hp, Z.Hp - 38); assert.equal(B.yt, Z.yt); assert.equal(B.ys0, Z.ys0);      // its room comes out of the plot: the numbers under it stay where they are
});

test('hit and describe: a half hour of the open-interest strip, with what the half hour was', () => {
  const M = C.build([D1, D2, { day: '2026-12-24', mins: withOI(D3.mins, 100000, 101000) }]), L = C.layout(M, 900, 640, { ...VIEW, oi: 1 }), sl = L.slots[2];
  const h = C.hit(L, sl.strip.x0 + sl.strip.col * 0.5, L.yo0 + 10);
  assert.deepEqual(h, { k: 2, part: 'oi', j: 0, price: null });
  assert.match(C.describe(M, L, h, x => x.toFixed(2), String), /OI \+1000 \(long build-up\)$/);
  assert.doesNotMatch(C.describe(C.build([D1, D2, D3]), L, { k: 2, part: 'pane', j: 0, price: null }, x => x.toFixed(2), String), /OI/);
});

test('read: every line says whether it is part of the story of the day or one of its numbers', () => {
  const up = { day: '2026-12-24', mins: withOI(HH([[1300, 1310], [1304, 1312], [1306, 1314], [1308, 1316], [1310, 1318], [1312, 1320]]), 100000, 101000) };
  const R = C.read(C.build([D1, D2, up]), x => x.toFixed(2)), keys = g => R.filter(r => r.g === g).map(r => r.k);
  assert.deepEqual(keys('story'), ['day type so far', 'opening', 'open', 'in control', 'shape', 'value vs yesterday']);
  assert.deepEqual(keys('numbers'), ['first hour', 'beyond it', 'letters above / below POC', 'rotation factor', 'VWAP', 'OI on the day', 'single prints', 'untouched POCs']);
  assert.equal(R.length, 14);
});

// ---- after the independent review of the fuller view ----
test('refs: a first-hour multiple the day has reached to the paisa is not listed as not reached', () => {
  // first hour 1,302.00 to 1,310.20: its range 1.5 times over is 1,314.30, which the sum makes 1314.3000000000002; the day's high is 1,314.30
  const day = { day: '2026-12-24', mins: [...fill(0, 59, 1302, 1310.2), ...fill(60, 89, 1306, 1314.3), ...fill(90, 119, 1306, 1310)] };
  const M = C.build([D1, D2, day]), T = M.sessions[2];
  assert.equal(T.P.hi, 1314.3);
  assert.ok(T.P.ib.h + (T.P.ib.h - T.P.ib.l) / 2 > T.P.hi, 'the sum is a hair over the high: the case this test is about');
  const R = C.refs(M, 3), names = R.above.concat(R.below).map(x => `${x.t} ${x.p}`);
  assert.ok(!names.includes('IB ×1.5 1314.3'), names.join(' | '));
  assert.ok(names.includes('IB ×2 1318.4'), names.join(' | '));
  assert.deepEqual(C.ibMarks(T.P).map(x => [x.m, x.p, x.up]), [['2', 1318.4, 1], ['1.5', 1297.9, -1], ['2', 1293.8, -1]]);
});

test('ibMarks: nothing before the first hour is over, or when it has no range', () => {
  assert.deepEqual(C.ibMarks(C.build([D1, D2, { day: '2026-12-24', mins: fill(0, 40, 1302, 1310) }]).sessions[2].P), []);
  assert.deepEqual(C.ibMarks(C.build([D1, D2, { day: '2026-12-24', mins: fill(0, 80, 1302, 1302) }]).sessions[2].P), []);
  assert.deepEqual(C.ibMarks(null), []);
});

test('build: the shape and who is in control wait for finished half hours', () => {
  const three = HH([[1300, 1310], [1302, 1312], [1304, 1314]]);
  const at1045 = C.build([D1, D2, { day: '2026-12-24', mins: [...three, ...fill(90, 90, 1308, 1308)] }]).sessions[2];
  assert.equal(at1045.shape, null);
  assert.deepEqual(at1045.otf, { dir: 'up', n: 2, from: 'A' });
  const at1016 = C.build([D1, D2, { day: '2026-12-24', mins: [...three.slice(0, 60), ...fill(60, 61, 1306, 1306)] }]);
  assert.deepEqual(at1016.sessions[2].otf, { dir: null, n: 0, from: null });
  assert.equal(C.read(at1016, x => x.toFixed(2)).some(r => r.k === 'in control'), false, 'two finished half hours: no line yet');
});

test('read: the day\'s open interest says that it is the day\'s, and why it can differ from the card', () => {
  const up = { day: '2026-12-24', mins: withOI(HH([[1300, 1310], [1304, 1312], [1306, 1314], [1308, 1316], [1310, 1318], [1312, 1320]]), 100000, 101000) };
  const row = C.read(C.build([D1, D2, up]), x => x.toFixed(2)).find(r => r.k === 'OI on the day');
  assert.equal(row.v, '+1.00 % · long build-up');
  assert.match(row.t, /last 30 minutes/);
});

test('refs: measured from the price it is given (the live price), else from the model\'s own last price', () => {
  const M = C.build([D1, D2, D3]);
  assert.equal(C.refs(M, 3).last, 1329);
  assert.equal(C.refs(M, 3, 5, null).last, 1329);
  const R = C.refs(M, 3, 5, 1331);      // the price has moved on since the last stored minute
  assert.equal(R.last, 1331);
  assert.deepEqual(R.above, []);
  assert.deepEqual(R.below.slice(0, 3).map(x => [x.t, x.p]), [['poor H 23 Dec', 1330], ['IB ×2', 1330], ['heavy vol', 1325.5]]);
  assert.equal(R.below[0].pct, 0.08);
});

test('layout: on a small canvas the plot, the delta strip, the OI strip and the footers stand one under the other and stay on it', () => {
  const M = C.build([D1, D2, { day: '2026-12-24', mins: withOI(D3.mins, 100000, 101000) }]);
  for (const [W, H] of [[340, 420], [301, 682], [621, 650]]) {
    const L = C.layout(M, W, H, { ...VIEW, oi: 1 });
    assert.equal(L.Ho, 34);
    assert.ok(L.Hp >= 60, `plot ${L.Hp} at ${W}x${H}`);
    assert.ok(L.yd0 >= L.pT + L.Hp, 'the delta strip begins under the plot');
    assert.ok(L.yo0 >= L.yd0 + L.Hd, 'the OI strip begins under the delta strip');
    assert.ok(L.ys0 >= L.yo0 + L.Ho, 'the footers begin under the OI strip');
    assert.ok(L.ys0 + L.Hs <= H, `the footers end at ${L.ys0 + L.Hs} on a canvas ${H} high`);
    L.slots.forEach(q => { assert.ok(q.x1 > q.x0 && q.let.w > 0 && q.rh > 0, 'every session has room'); });
  }
});
