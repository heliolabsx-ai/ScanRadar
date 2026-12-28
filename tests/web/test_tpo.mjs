import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const here = path.dirname(fileURLToPath(import.meta.url));
(0, eval)(readFileSync(path.join(here, '../../web/tpo.js'), 'utf8'));
const T = globalThis.ScanTPO;

// One-minute bars: `fill(m0, m1, l, h)` = every minute from m0 to m1 trades the whole l..h range.
const bar = (m, l, h, extra = {}) => ({ m, o: l, h, l, c: h, v: 10, ...extra });
const fill = (m0, m1, l, h) => { const out = []; for (let m = m0; m <= m1; m++) out.push(bar(m, l, h)); return out; };
const rowOf = (P, p) => P.rows.find(r => r.p === p);

test('the row is about 0.07 % of the price, on a 1 / 2 / 2.5 / 5 ladder, never under one paisa', () => {
  // a stock under 250 rupees trades in steps of one paisa: IDEA's whole day can be 24 paise
  assert.equal(T.rowSize(11), 0.01);
  assert.equal(T.rowSize(19), 0.01);
  assert.equal(T.rowSize(31), 0.02);
  assert.equal(T.rowSize(40), 0.02);      // never 0.025: a row is a whole number of paise
  assert.equal(T.rowSize(60), 0.05);
  assert.equal(T.rowSize(3), 0.01);
  assert.equal(T.rowSize(100), 0.05);
  assert.equal(T.rowSize(250), 0.2);
  assert.equal(T.rowSize(600), 0.5);
  assert.equal(T.rowSize(1300), 1);
  assert.equal(T.rowSize(2450), 2);
  assert.equal(T.rowSize(7000), 5);
  assert.equal(T.rowSize(15000), 10);
  assert.equal(T.rowSize(32000), 25);
  assert.equal(T.rowSize(140000), 100);
  assert.equal(T.rowSize(0), 0.05);
  assert.equal(T.rowSize(NaN), 0.05);
});

test('letters: A is 09:15, a new one every 30 minutes, M is the last quarter hour', () => {
  assert.equal(T.periodOf(0), 0); assert.equal(T.periodOf(29), 0); assert.equal(T.periodOf(30), 1); assert.equal(T.periodOf(374), 12);
  assert.equal(T.letter(0), 'A'); assert.equal(T.letter(12), 'M'); assert.equal(T.letter(25), 'Z'); assert.equal(T.letter(26), 'a');
});

test('a period prints one TPO in every row between its low and its high', () => {
  const P = T.profile([...fill(0, 29, 100, 104), ...fill(30, 59, 102, 106), ...fill(60, 89, 103, 105)], { row: 1 });
  assert.equal(P.row, 1);
  assert.deepEqual(P.rows.map(r => [r.p, r.n, r.s]), [[100, 1, 'A'], [101, 1, 'A'], [102, 2, 'AB'], [103, 3, 'ABC'], [104, 3, 'ABC'], [105, 2, 'BC'], [106, 1, 'B']]);
  assert.equal(P.total, 13); assert.equal(P.periods, 3);
  assert.equal(P.open, 100); assert.equal(P.hi, 106); assert.equal(P.lo, 100); assert.equal(P.last, 105);
});

test('the point of control is the longest row; of two equal rows the one nearer the middle of the range', () => {
  const P = T.profile([...fill(0, 29, 100, 104), ...fill(30, 59, 102, 106), ...fill(60, 89, 103, 105)], { row: 1 });
  assert.equal(P.pocRow.p, 103);          // rows 103 and 104 both hold 3; the range 100..106 has its middle at 103
  assert.equal(P.poc, 103.5);             // the line is drawn through the middle of the row
});

test('the value area grows from the point of control two rows at a time, towards the heavier side, to 70 % of the TPOs', () => {
  const P = T.profile([...fill(0, 29, 100, 104), ...fill(30, 59, 102, 106), ...fill(60, 89, 103, 105)], { row: 1 });
  // 13 TPOs, 70 % = 9.1. Start 103 (3). Above 104+105 = 5, below 102+101 = 3: up, 8. Above 106 = 1, below 3: down, 11.
  assert.equal(P.val, 101); assert.equal(P.vah, 106); assert.equal(P.vaN, 11);
  assert.deepEqual(P.rows.map(r => r.va), [false, true, true, true, true, true, false]);
});

test('the value area takes the other side when one side has no row left', () => {
  // the longest row is the top one: nothing above it, so it can only grow down
  const P = T.profile([...fill(0, 29, 100, 103), ...fill(30, 59, 103, 103), ...fill(60, 89, 103, 103), ...fill(90, 119, 102, 103)], { row: 1 });
  assert.equal(P.pocRow.p, 103); assert.equal(P.pocRow.n, 4);
  assert.equal(P.total, 8);               // 100 A, 101 A, 102 AD, 103 ABCD; 70 % = 5.6: 103 (4) + 102 and 101 (3) = 7
  assert.equal(P.vah, 104); assert.equal(P.val, 101); assert.equal(P.vaN, 7);
});

test('a period fills its whole range even where no single minute traded', () => {
  const P = T.profile([bar(0, 100, 100.5), bar(1, 103, 103.5)], { row: 1 });
  assert.deepEqual(P.rows.map(r => [r.p, r.s]), [[100, 'A'], [101, 'A'], [102, 'A'], [103, 'A']]);
});

test('a gap between two periods leaves rows without a TPO, and they never become the point of control', () => {
  const P = T.profile([...fill(0, 29, 100, 101), ...fill(30, 59, 105, 106)], { row: 1 });
  assert.deepEqual(P.rows.map(r => [r.p, r.n]), [[100, 1], [101, 1], [102, 0], [103, 0], [104, 0], [105, 1], [106, 1]]);
  assert.equal(P.pocRow.p, 101);          // 101 and 105 are equally near the middle (103): the lower one
  assert.equal(P.total, 4);
});

test('the first hour (A and B) is the initial balance, and it is marked done once C has started', () => {
  const early = T.profile([...fill(0, 29, 100, 104), ...fill(30, 44, 102, 106)], { row: 1 });
  assert.deepEqual(early.ib, { h: 106, l: 100, done: false });
  assert.equal(rowOf(early, 106).s, 'B'); assert.equal(early.periods, 2);
  const later = T.profile([...fill(0, 29, 100, 104), ...fill(30, 59, 102, 106), bar(60, 110, 111)], { row: 1 });
  assert.deepEqual(later.ib, { h: 106, l: 100, done: true });
});

test('the forming minute, a flat bar at its open, prints its letter where the price is', () => {
  const P = T.profile([...fill(0, 59, 100, 102), { m: 60, o: 104.2, h: 104.2, l: 104.2, c: 104.2, v: 0, stub: true }], { row: 1 });
  assert.equal(rowOf(P, 104).s, 'C'); assert.equal(rowOf(P, 103).n, 0); assert.equal(P.last, 104.2);
});

test('rows are counted in paise, so a price on a row boundary lands in its own row', () => {
  const P = T.profile([bar(0, 100.15, 100.15)], { row: 0.05 });   // 100.15 / 0.05 is 2002.9999999999998 in floating point
  assert.equal(P.rows.length, 1); assert.equal(P.rows[0].p, 100.15);
  assert.equal(P.poc, 100.175); assert.equal(P.val, 100.15); assert.equal(P.vah, 100.2);
});

test('without a row the session takes it from its first price, and bars may carry a timestamp', () => {
  const P = T.profile([{ ts: '2026-12-18T09:15:00+05:30', o: 1300, h: 1302, l: 1299.5, c: 1301 }, { ts: '2026-12-18T09:45:00+05:30', o: 1301, h: 1301, l: 1300, c: 1300 }]);
  assert.equal(P.row, 1); assert.equal(P.periods, 2);
  assert.deepEqual(P.rows.map(r => [r.p, r.s]), [[1299, 'A'], [1300, 'AB'], [1301, 'AB'], [1302, 'A']]);
});

test('a flat session is one row: point of control and value area are that row', () => {
  const P = T.profile(fill(0, 89, 500, 500), { row: 0.5 });
  assert.equal(P.rows.length, 1); assert.equal(P.total, 3); assert.equal(P.val, 500); assert.equal(P.vah, 500.5); assert.equal(P.poc, 500.25);
});

test('no bars, or only bars before the bell, give no profile', () => {
  assert.equal(T.profile([]), null); assert.equal(T.profile(null), null);
  assert.equal(T.profile([{ m: -3, o: 10, h: 10, l: 10, c: 10 }]), null);
});

test('where the price is against a value area', () => {
  assert.equal(T.where(107, 101, 106), 'above'); assert.equal(T.where(100.5, 101, 106), 'below');
  assert.equal(T.where(101, 101, 106), 'inside'); assert.equal(T.where(106, 101, 106), 'inside');
  assert.equal(T.where(null, 101, 106), null); assert.equal(T.where(103, null, 106), null);
});

// ---- volume profile: the same rows as the letters, filled with traded volume ----
const vrow = (V, p) => V.rows.find(r => r.p === p);

test('volume profile: a minute spreads its volume evenly over the rows it touched', () => {
  const V = T.volume([bar(0, 100, 102.5, { v: 300 }), bar(1, 102, 102.5, { v: 100 })], { row: 1 });
  assert.deepEqual(V.rows.map(r => [r.p, r.v]), [[100, 100], [101, 100], [102, 200]]);
  assert.equal(V.total, 400); assert.equal(V.row, 1);
});

test('volume profile: its rows are the rows of the letters', () => {
  const mins = [...fill(0, 29, 100, 104.5), ...fill(30, 59, 102, 106.5), ...fill(60, 89, 103, 105.5)];
  const P = T.profile(mins, { row: 1 }), V = T.volume(mins, { row: 1 });
  assert.deepEqual(V.rows.map(r => r.p), P.rows.map(r => r.p));
  assert.equal(Math.round(V.total), 900);
});

test('volume profile: point of control is the row with the most volume, the value area holds 70 % of it', () => {
  const V = T.volume([bar(0, 100, 100.5, { v: 50 }), bar(1, 101, 101.5, { v: 100 }), bar(2, 102, 102.5, { v: 500 }), bar(3, 103, 103.5, { v: 250 }), bar(4, 104, 104.5, { v: 60 }), bar(5, 105, 105.5, { v: 40 })], { row: 1 });
  assert.equal(V.pocRow.p, 102); assert.equal(V.poc, 102.5);
  assert.equal(V.val, 102); assert.equal(V.vah, 105);                    // 500, then the two rows above (310) beat the two below (150): 810 of 1,000
  assert.deepEqual(V.rows.filter(r => r.va).map(r => r.p), [102, 103, 104]);
  assert.equal(V.vaV, 810);
});

test('volume profile: equal rows give the one nearer the middle of the range, then the lower', () => {
  const V = T.volume([bar(0, 100, 100.5, { v: 90 }), bar(1, 101, 101.5, { v: 90 }), bar(2, 102, 102.5, { v: 10 }), bar(3, 103, 103.5, { v: 90 })], { row: 1 });
  assert.equal(V.pocRow.p, 101);
});

test('volume profile: a bar without volume (the forming stub) keeps its row and adds nothing', () => {
  const V = T.volume([bar(0, 100, 100.5, { v: 80 }), bar(1, 103, 103.5, { v: 0 })], { row: 1 });
  assert.deepEqual(V.rows.map(r => [r.p, r.v]), [[100, 80], [101, 0], [102, 0], [103, 0]]);
  assert.equal(V.pocRow.p, 100); assert.equal(V.val, 100); assert.equal(V.vah, 101);
});

test('volume profile: the row comes from the first price, as for the letters, and bars may carry ts', () => {
  const V = T.volume([{ ts: '2026-12-18T09:15:00+05:30', o: 1300, h: 1301.5, l: 1300, c: 1301, v: 40 }]);
  assert.equal(V.row, 1); assert.deepEqual(V.rows.map(r => [r.p, r.v]), [[1300, 20], [1301, 20]]);
});

test('volume profile: no bars or no volume at all give none', () => {
  assert.equal(T.volume([]), null); assert.equal(T.volume(null), null);
  assert.equal(T.volume([bar(0, 100, 101, { v: 0 })], { row: 1 }), null);
  assert.equal(T.volume([{ m: -2, o: 10, h: 10, l: 10, c: 10, v: 50 }]), null);
});

// ---- the two ends of the letters: a poor high or low, or a tail ----
test('poor high: two or more letters in the top row; a tail is the single letters at an end', () => {
  // A trades 100..104, B 102..104 (the same top row), C 101..103; the bottom row holds A alone
  const P = T.profile([...fill(0, 29, 100, 104.5), ...fill(30, 59, 102, 104.5), ...fill(60, 89, 101, 103.5)], { row: 1 });
  const E = T.ends(P);
  assert.deepEqual(E.high, { px: 104.5, poor: true, n: 2, tail: 0 });
  assert.deepEqual(E.low, { px: 100, poor: false, n: 1, tail: 1 });
});

test('poor low: the mirror; a long tail counts its rows', () => {
  // A 100..103, B 100..102 (the same bottom row), C 101..107: rows 104..107 hold C alone
  const P = T.profile([...fill(0, 29, 100, 103.5), ...fill(30, 59, 100, 102.5), ...fill(60, 89, 101, 107.5)], { row: 1 });
  const E = T.ends(P);
  assert.deepEqual(E.low, { px: 100, poor: true, n: 2, tail: 0 });
  assert.deepEqual(E.high, { px: 107.5, poor: false, n: 1, tail: 4 });
});

test('ends: one half hour alone has no tail and no poor end yet, and no profile gives none', () => {
  // nothing has turned the price away from either end until a second half hour has traded
  const E = T.ends(T.profile(fill(0, 20, 100, 102.5), { row: 1 }));
  assert.deepEqual(E.high, { px: 102.5, poor: false, n: 1, tail: 0 }); assert.deepEqual(E.low, { px: 100, poor: false, n: 1, tail: 0 });
  assert.equal(T.ends(null), null);
});

test('ends: half hours that never share a row: each end is the tail of its own half hour, not of the whole profile', () => {
  // A 100..102, B 103..106: no row holds two letters
  const E = T.ends(T.profile([...fill(0, 29, 100, 102.5), ...fill(30, 59, 103, 106.5)], { row: 1 }));
  assert.equal(E.low.tail, 3); assert.equal(E.high.tail, 4); assert.equal(E.low.poor, false); assert.equal(E.high.poor, false);
});

// ---- delta at each price: the buy/sell split on the rows of the volume profile ----
test('volume profile: the buy/sell split of a minute is spread over its rows like its volume', () => {
  const V = T.volume([bar(0, 100, 101.5, { v: 200, d: 60 }), bar(1, 101, 101.5, { v: 100, d: -90 }), bar(2, 102, 102.5, { v: 50 })], { row: 1 });
  assert.deepEqual(V.rows.map(r => [r.p, r.d]), [[100, 30], [101, -60], [102, 0]]);
  assert.equal(V.delta, -30); assert.equal(V.dTop, 60);
});

test('volume profile: a session without a stored buy/sell split has no delta', () => {
  const V = T.volume([bar(0, 100, 101.5, { v: 200 }), bar(1, 101, 101.5, { v: 100, d: 0 }), bar(2, 101, 101.5, { v: 100, d: null })], { row: 1 });
  assert.equal(V.delta, null); assert.equal(V.dTop, 0); assert.deepEqual(V.rows.map(r => r.d), [0, 0]);
});

// ---- the half hours of a session, one by one ----
test('periods: each half hour with its letter, range, open, close, volume and delta, and its rows', () => {
  const mins = [bar(0, 100, 104, { d: 4 }), bar(29, 101, 103, { d: -1 }), bar(30, 102, 106, { d: 5 }), bar(95, 99, 101, { d: -7 })];
  const per = T.periods(mins, { row: 1 });
  assert.deepEqual(per.map(p => [p.j, p.s, p.l, p.h, p.o, p.c, p.v, p.d, p.a, p.z]),
    [[0, 'A', 100, 104, 100, 103, 20, 3, 100, 104], [1, 'B', 102, 106, 102, 106, 10, 5, 102, 106], [3, 'D', 99, 101, 99, 101, 10, -7, 99, 101]]);
});

test('periods: a session without a stored buy/sell split has no delta in any half hour', () => {
  const per = T.periods([bar(0, 100, 104, { d: 0 }), bar(31, 100, 104)], { row: 1 });
  assert.deepEqual(per.map(p => p.d), [null, null]);
  assert.deepEqual(T.periods([]), []);
});

// ---- single prints ----
test('single prints: rows of one letter inside the profile, away from both ends', () => {
  // A 100-104, B 108-112, C 103-109: rows 105..107 hold C alone, between two wider areas
  const P = T.profile([...fill(0, 29, 100, 104), ...fill(30, 59, 108, 112), ...fill(60, 89, 103, 109)], { row: 1 });
  assert.deepEqual(P.rows.map(r => r.n), [1, 1, 1, 2, 2, 1, 1, 1, 2, 2, 1, 1, 1]);
  assert.deepEqual(T.singles(P), [{ lo: 105, hi: 108, rows: 3, s: 'C' }]);
});

test('single prints: a tail at either end is not one, and a lone row needs min = 1', () => {
  const P = T.profile([...fill(0, 29, 100, 104), ...fill(30, 59, 102, 103), ...fill(60, 89, 105, 108), ...fill(90, 119, 104, 108)], { row: 1 });
  assert.deepEqual(P.rows.map(r => r.n), [1, 1, 2, 2, 2, 2, 2, 2, 2]);
  assert.deepEqual(T.singles(P), []);
  const Q = T.profile([...fill(0, 29, 100, 104), ...fill(30, 59, 100, 103), ...fill(60, 89, 106, 108), ...fill(90, 119, 104, 108), ...fill(120, 149, 106, 108)], { row: 1 });
  assert.deepEqual(Q.rows.map(r => r.n), [2, 2, 2, 2, 2, 1, 3, 3, 3]);
  assert.deepEqual(T.singles(Q), []);
  assert.deepEqual(T.singles(Q, 1), [{ lo: 105, hi: 106, rows: 1, s: 'D' }]);
  assert.deepEqual(T.singles(null), []);
});

// ---- counts of a profile ----
test('stats: letters above and below the point of control, and the rotation factor', () => {
  // A 100-104, B 102-106 (+1 high, +1 low), C 101-105 (-1, -1), D 103-108 (+1, +1) → rotation +2
  const mins = [...fill(0, 29, 100, 104), ...fill(30, 59, 102, 106), ...fill(60, 89, 101, 105), ...fill(90, 119, 103, 108)];
  const P = T.profile(mins, { row: 1 }), st = T.stats(P, T.periods(mins, { row: 1 }));
  assert.deepEqual(P.rows.map(r => r.n), [1, 2, 3, 4, 4, 3, 2, 1, 1]);
  assert.equal(P.pocRow.p, 104);      // of the two rows of four, the one in the middle of the range
  assert.equal(st.below, 10); assert.equal(st.above, 7);
  assert.equal(st.above + st.below + P.pocRow.n, P.total);
  assert.equal(st.rf, 2);
});

test('stats: how far the day went beyond its first hour, and which half hours did it', () => {
  // first hour 100-110; C to 113 (new high), D to 112 (not a new high), E to 116 (new high), F down to 97 (new low)
  const mins = [...fill(0, 29, 100, 108), ...fill(30, 59, 104, 110), ...fill(60, 89, 106, 113), ...fill(90, 119, 107, 112), ...fill(120, 149, 109, 116), ...fill(150, 179, 97, 110)];
  const P = T.profile(mins, { row: 1 }), st = T.stats(P, T.periods(mins, { row: 1 }));
  assert.equal(st.ib, 10); assert.equal(st.range, 19);
  assert.equal(st.extUp, 6); assert.equal(st.extDn, 3);
  assert.equal(st.upBy, 'CE'); assert.equal(st.dnBy, 'F');
});

test('stats: until the first hour is over there is no extension to speak of', () => {
  const mins = fill(0, 40, 100, 108), st = T.stats(T.profile(mins, { row: 1 }), T.periods(mins, { row: 1 }));
  assert.equal(st.ib, 8); assert.equal(st.extUp, null); assert.equal(st.extDn, null); assert.equal(st.upBy, ''); assert.equal(st.dnBy, '');
  assert.equal(T.stats(null, []), null);
});

// ---- the kind of day, by the first-hour rule ----
const typeOf = mins => { const P = T.profile(mins, { row: 1 }); return T.dayType(P, T.stats(P, T.periods(mins, { row: 1 }))); };
test('day type: the first hour holds the whole range = normal', () => {
  assert.deepEqual(typeOf([...fill(0, 59, 100, 110), ...fill(60, 200, 102, 108)]), { type: 'normal', dir: null });
  assert.deepEqual(typeOf([...fill(0, 59, 100, 110), ...fill(60, 200, 102, 110.5)]), { type: 'normal', dir: null });      // half a row beyond is no extension
});

test('day type: beyond the first hour on one side by less than its range = normal variation', () => {
  assert.deepEqual(typeOf([...fill(0, 59, 100, 110), ...fill(60, 200, 104, 115)]), { type: 'variation', dir: 'up' });
  assert.deepEqual(typeOf([...fill(0, 59, 100, 110), ...fill(60, 200, 96, 106)]), { type: 'variation', dir: 'down' });
});

test('day type: beyond it by its whole range or more and still at that end = trend; back in the middle it is a variation', () => {
  assert.deepEqual(typeOf([...fill(0, 59, 100, 110), ...fill(60, 200, 108, 122)]), { type: 'trend', dir: 'up' });
  assert.deepEqual(typeOf([...fill(0, 59, 100, 110), ...fill(60, 200, 86, 104), bar(201, 87, 88)]), { type: 'trend', dir: 'down' });
  assert.deepEqual(typeOf([...fill(0, 59, 100, 110), ...fill(60, 200, 108, 122), bar(201, 108, 109)]), { type: 'variation', dir: 'up' });
});

test('day type: beyond the first hour on both sides = neutral; ending in the top or bottom quarter = neutral extreme', () => {
  assert.deepEqual(typeOf([...fill(0, 59, 100, 110), ...fill(60, 120, 104, 114), ...fill(121, 200, 96, 106), bar(201, 104, 105)]), { type: 'neutral', dir: null });
  assert.deepEqual(typeOf([...fill(0, 59, 100, 110), ...fill(60, 120, 96, 106), ...fill(121, 200, 104, 114)]), { type: 'neutral-extreme', dir: 'up' });
  assert.deepEqual(typeOf([...fill(0, 59, 100, 110), ...fill(60, 120, 104, 114), ...fill(121, 200, 96, 106), bar(201, 96, 97)]), { type: 'neutral-extreme', dir: 'down' });
});

test('day type: none before the first hour is over', () => {
  assert.equal(typeOf(fill(0, 45, 100, 110)), null);
  assert.equal(T.dayType(null, null), null);
});

test('day type in words', () => {
  assert.equal(T.typeLabel({ type: 'normal', dir: null }), 'normal');
  assert.equal(T.typeLabel({ type: 'variation', dir: 'up' }), 'normal variation ↑');
  assert.equal(T.typeLabel({ type: 'trend', dir: 'down' }), 'trend ↓');
  assert.equal(T.typeLabel({ type: 'neutral', dir: null }), 'neutral');
  assert.equal(T.typeLabel({ type: 'neutral-extreme', dir: 'up' }), 'neutral, ending high');
  assert.equal(T.typeLabel(null), '');
});

// ---- today against yesterday ----
test("value against yesterday's: higher, overlapping, inside, outside, unchanged", () => {
  const Q = { val: 100, vah: 110 }, m = (val, vah) => T.migration({ val, vah }, Q);
  assert.equal(m(110, 118), 'higher'); assert.equal(m(112, 120), 'higher');
  assert.equal(m(104, 114), 'overlap-higher'); assert.equal(m(100, 114), 'overlap-higher'); assert.equal(m(104, 110.5), 'overlap-higher');
  assert.equal(m(90, 100), 'lower'); assert.equal(m(96, 106), 'overlap-lower'); assert.equal(m(96, 110), 'overlap-lower');
  assert.equal(m(102, 108), 'inside'); assert.equal(m(100, 108), 'inside'); assert.equal(m(102, 110), 'inside');
  assert.equal(m(98, 112), 'outside'); assert.equal(m(100, 110), 'unchanged');
  assert.equal(T.migration(null, Q), null); assert.equal(T.migration({ val: 1, vah: 2 }, null), null);
});

test("where the session opened against yesterday's value and range", () => {
  const Q = { val: 100, vah: 110, lo: 95, hi: 114 }, o = p => T.openWhere(p, Q);
  assert.equal(o(116), 'gap-up'); assert.equal(o(114), 'above-value'); assert.equal(o(111), 'above-value');
  assert.equal(o(110), 'in-value'); assert.equal(o(105), 'in-value'); assert.equal(o(100), 'in-value');
  assert.equal(o(97), 'below-value'); assert.equal(o(95), 'below-value'); assert.equal(o(94), 'gap-down');
  assert.equal(T.openWhere(null, Q), null); assert.equal(T.openWhere(100, null), null);
});

test('a point of control stays untouched until a later session trades at it', () => {
  const list = [{ poc: 100, lo: 95, hi: 105 }, { poc: 120, lo: 110, hi: 125 }, { poc: 112, lo: 108, hi: 121 }, { poc: 130, lo: 126, hi: 133 }];
  assert.deepEqual(T.untouched(list), [{ k: 0, poc: 100, by: null }, { k: 1, poc: 120, by: 2 }, { k: 2, poc: 112, by: null }]);
  assert.deepEqual(T.untouched([{ poc: 100, lo: 95, hi: 105 }]), []);
  assert.deepEqual(T.untouched([null, { poc: 100, lo: 95, hi: 105 }, { poc: 104, lo: 100, hi: 108 }]), [{ k: 1, poc: 100, by: 2 }]);
});

// ---- fixes after the review of 28 Dec 2026 ----
test('the profile says at which minute its bars begin', () => {
  assert.equal(T.profile(fill(0, 40, 100, 102), { row: 1 }).from, 0);
  assert.equal(T.profile(fill(25, 90, 100, 102), { row: 1 }).from, 25);
  assert.equal(T.profile([bar(70, 100, 101), bar(65, 100, 101)], { row: 1 }).from, 65);      // whatever the order of the bars
});

test('day type: the smallest extension that counts can be given, so that taller rows on the screen change nothing', () => {
  // first hour 1,300-1,310, the day 1,296-1,314.50: beyond it on both sides, whatever the height of a row
  const mins = [...fill(0, 59, 1300, 1310), ...fill(60, 120, 1304, 1314.5), ...fill(121, 200, 1296, 1306), bar(201, 1304, 1305)];
  const P = T.profile(mins, { row: 5 }), st = T.stats(P, T.periods(mins, { row: 5 }));
  assert.deepEqual(T.dayType(P, st), { type: 'normal', dir: null });      // by its own rows of 5 neither side is a row beyond
  assert.deepEqual(T.dayType(P, st, 1), { type: 'neutral', dir: null });
});

test("an open under yesterday's low is a gap down even when the value area's bottom row starts lower", () => {
  // yesterday's low of 1,300.60 is in the row 1,300-1,301, so the value area's lower edge reads 1,300
  const Q = { val: 1300, vah: 1310, lo: 1300.6, hi: 1309.4 };
  assert.equal(T.openWhere(1300.2, Q), 'gap-down'); assert.equal(T.openWhere(1300.6, Q), 'in-value');
  assert.equal(T.openWhere(1309.8, Q), 'gap-up'); assert.equal(T.openWhere(1309.4, Q), 'in-value');
});

test('a point of control is touched by a later session that trades anywhere in its row', () => {
  // the row 60.10-60.15 (a = its lower edge, b = its upper edge, which belongs to the next row); its middle is 60.125
  const s = { poc: 60.125, a: 60.1, b: 60.15, lo: 59.5, hi: 61 }, by = later => T.untouched([s, later])[0].by;
  assert.equal(by({ poc: 59.8, lo: 59.4, hi: 60.1 }), 1);      // a high of exactly 60.10 is in the row
  assert.equal(by({ poc: 60.4, lo: 60.14, hi: 60.9 }), 1);      // so is a low of 60.14, short of the middle
  assert.equal(by({ poc: 60.4, lo: 60.15, hi: 60.9 }), null);      // 60.15 is the next row
  assert.equal(by({ poc: 59.8, lo: 59.4, hi: 60.05 }), null);
});

// ---- a steady row height: set from the first stored session of the shown day's month, not from each day's own first price ----
test("the row's anchor is the first stored session of the day's month, never one after the day", () => {
  const days = ['2026-12-28', '2026-12-24', '2026-12-23', '2026-12-01', '2026-11-30', '2026-11-02', '2026-08-31', '2026-08-18'];
  assert.equal(T.anchorDay(days, '2026-12-28'), '2026-12-01');
  assert.equal(T.anchorDay(days, '2026-12-23'), '2026-12-01');
  assert.equal(T.anchorDay(days, '2026-12-01'), '2026-12-01');          // the month's first session anchors itself
  assert.equal(T.anchorDay(days, '2026-11-30'), '2026-11-02');          // the month before: its own first stored session
  assert.equal(T.anchorDay(days, '2026-08-31'), '2026-08-18');          // the first stored month begins where the store begins
  assert.equal(T.anchorDay(['2026-12-05'], '2026-12-02'), null);        // a replay never looks at a later session
  assert.equal(T.anchorDay([], '2026-12-28'), null);
  assert.equal(T.anchorDay(null, '2026-12-28'), null);
});

test('the day shown need not be stored yet, and a new year is a new month', () => {
  assert.equal(T.anchorDay(['2026-12-24', '2026-12-01'], '2026-12-28'), '2026-12-01');          // a running session before its first candle
  assert.equal(T.anchorDay(['2027-01-01', '2026-12-31', '2026-12-01'], '2027-01-04'), '2027-01-01');
  assert.equal(T.anchorDay(['2026-12-31', '2026-12-01'], '2027-01-04'), null);                  // nothing of the month stored: the day's own first price
  assert.equal(T.anchorDay(['2026-10-01', '2026-09-30'], '2026-10-15'), '2026-10-01');
});
