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

// ---- reads added for the fuller profile view: how the session opened, who is in control, the shape, balance, volume nodes, OI ----
// a path of one-minute bars through the prices given as [minute, price] points, joined by straight lines
const path1 = (pts, extra = {}) => { const out = []; for (let k = 0; k + 1 < pts.length; k++) { const [m0, p0] = pts[k], [m1, p1] = pts[k + 1]; for (let m = m0; m < m1; m++) { const a = p0 + (p1 - p0) * (m - m0) / (m1 - m0), b = p0 + (p1 - p0) * (m + 1 - m0) / (m1 - m0); out.push({ m, o: a, h: Math.max(a, b), l: Math.min(a, b), c: b, v: 10, ...extra }); } } return out; };

test('opening type: a drive leaves the open at once and holds', () => {
  assert.deepEqual(T.openType(path1([[0, 100], [30, 115]])), { type: 'drive', dir: 'up', done: false });
  assert.deepEqual(T.openType(path1([[0, 100], [30, 88], [40, 88]])), { type: 'drive', dir: 'down', done: true });
});

test('opening type: a test the other way first, then a drive through the open', () => {
  // down 3 in five minutes, then up 13 from there: the dip is 23 % of the half hour's range
  assert.deepEqual(T.openType(path1([[0, 100], [5, 97], [30, 110]])), { type: 'test-drive', dir: 'up', done: false });
  assert.deepEqual(T.openType(path1([[0, 100], [5, 103], [30, 90]])), { type: 'test-drive', dir: 'down', done: false });
});

test('opening type: a first move of over 40 % of the range that is rejected and reversed', () => {
  assert.deepEqual(T.openType(path1([[0, 100], [10, 106], [30, 94]])), { type: 'rejection-reverse', dir: 'down', done: false });
  assert.deepEqual(T.openType(path1([[0, 100], [10, 94], [30, 106]])), { type: 'rejection-reverse', dir: 'up', done: false });
});

test('opening type: both ways around the open without holding either is an auction', () => {
  assert.deepEqual(T.openType(path1([[0, 100], [8, 102], [18, 98], [30, 100.2]])), { type: 'auction', dir: null, done: false });
  assert.deepEqual(T.openType(path1([[0, 100], [30, 100]])), { type: 'auction', dir: null, done: false });      // no range at all
  // up at once, but half of it given back by the end of the half hour: not a drive
  assert.deepEqual(T.openType(path1([[0, 100], [15, 110], [30, 105]])), { type: 'auction', dir: null, done: false });
});

test('opening type: nothing before fifteen minutes are in, and nothing after the first half hour changes it', () => {
  // on 300 real stock-sessions the type named after five minutes was another one at 09:45 in half of them
  assert.equal(T.openType(path1([[0, 100], [14, 104]])), null);
  assert.equal(T.openType([]), null);
  assert.deepEqual(T.openType(path1([[0, 100], [15, 104]])), { type: 'drive', dir: 'up', done: false });
  // a drive up in the first half hour, then a collapse: still a drive up, and the half hour is over
  assert.deepEqual(T.openType(path1([[0, 100], [30, 115], [90, 80]])), { type: 'drive', dir: 'up', done: true });
});

const PER = (hl) => hl.map(([h, l], j) => ({ j, s: T.letter(j), h, l }));

test('one-time framing: lows that hold for two half hours or more = up, highs that hold = down', () => {
  assert.deepEqual(T.otf(PER([[110, 100], [112, 101], [113, 102], [115, 103]])), { dir: 'up', n: 3, from: 'A' });
  assert.deepEqual(T.otf(PER([[110, 100], [112, 101], [111, 99], [113, 100], [114, 101]])), { dir: 'up', n: 2, from: 'C' });
  assert.deepEqual(T.otf(PER([[110, 100], [109, 97], [108, 95], [107, 96]])), { dir: 'down', n: 3, from: 'A' });
});

test('one-time framing: one comparison is not enough, and half hours inside each other say nothing', () => {
  assert.deepEqual(T.otf(PER([[110, 100], [112, 101]])), { dir: null, n: 0, from: null });
  assert.deepEqual(T.otf(PER([[110, 100]])), { dir: null, n: 0, from: null });
  assert.deepEqual(T.otf([]), { dir: null, n: 0, from: null });
  // each half hour inside the one before: its low held and its high held
  assert.deepEqual(T.otf(PER([[110, 100], [109, 101], [108, 102]])), { dir: null, n: 0, from: null });
  // a lower low in the last half hour ends a run of rising lows
  assert.deepEqual(T.otf(PER([[110, 100], [112, 101], [113, 102], [114, 101.5]])), { dir: null, n: 0, from: null });
});

// half hours given as [low, high] at prices near 1,300 (a row is ₹1)
const HH = list => [].concat(...list.map(([l, h], j) => fill(j * 30, j * 30 + 29, l, h)));

test('shape: nothing in the first two hours, then balanced when the letters sit in the middle', () => {
  assert.equal(T.shape(T.profile(HH([[1300, 1310], [1302, 1308], [1303, 1307]]))), null);
  assert.deepEqual(T.shape(T.profile(HH([[1300, 1310], [1302, 1308], [1303, 1307], [1303, 1307], [1302, 1308], [1300, 1310]]))), { type: 'D' });
});

test('shape: P = wide at the top with a thin stem below, b = the mirror', () => {
  assert.deepEqual(T.shape(T.profile(HH([[1300, 1310], [1306, 1310], [1306, 1310], [1306, 1310], [1306, 1310], [1306, 1310]]))), { type: 'P' });
  assert.deepEqual(T.shape(T.profile(HH([[1300, 1310], [1300, 1304], [1300, 1304], [1300, 1304], [1300, 1304], [1300, 1304]]))), { type: 'b' });
});

// A real session the letters-by-halves rule called balanced (ATHERENERG, 29 Dec 2026, one-rupee rows): the first half hour ran
// from the low to the high, the second stayed in the upper part, every later one in the lower 55 %. The top 43 % of the rows
// hold one or two letters, yet those rows add up to 35.5 % of all letters, a hair over that rule's 35 %.
const STEM_UP = [[2150.9, 2214.8], [2178, 2208.4], [2177.5, 2184.5], [2179.4, 2185.8], [2176, 2186.9], [2170, 2182.1], [2167, 2174.7],
  [2164, 2172.5], [2165, 2170.6], [2165.5, 2172.5], [2163.6, 2168.9], [2161.8, 2170.9], [2155.1, 2169.6]];

test('shape: b when a thin stem is the top third of the profile or more, however many letters the stem adds up to', () => {
  const P = T.profile(HH(STEM_UP), { row: 1 });
  assert.equal(P.rows.length, 65); assert.equal(P.total, 197);
  assert.deepEqual(T.shape(P), { type: 'b' });
});

test('shape: b when single prints are the top half and the busiest price sits at the top of the wide part, near the middle of the range', () => {
  // A from 1308 to 1340, then five half hours that each reach 1323 from further up: rows 1320-1323 hold six letters, the 17 rows above them one
  const P = T.profile(HH([[1308, 1340], [1310, 1323], [1312, 1323], [1315, 1323], [1318, 1323], [1320, 1323]]), { row: 1 });
  assert.equal(P.poc, 1323.5);      // of the four equal rows the one nearest the middle of the range: 47 % up, over the old rule's 45 %
  assert.deepEqual(T.shape(P), { type: 'b' });
});

test('shape: P is the mirror: a thin stem over the bottom third or more, the wide part above it', () => {
  const flip = list => list.map(([l, h]) => [+(4365.7 - h).toFixed(1), +(4365.7 - l).toFixed(1)]);      // the real session upside down
  assert.deepEqual(T.shape(T.profile(HH(flip(STEM_UP)), { row: 1 })), { type: 'P' });
  const P = T.profile(HH([[1308, 1340], [1325, 1338], [1325, 1336], [1325, 1333], [1325, 1330], [1325, 1328]]), { row: 1 });
  assert.equal(P.poc, 1325.5);      // 53 % up: under the 55 % the letters-by-halves rule asks for
  assert.deepEqual(T.shape(P), { type: 'P' });
});

test('shape: thin tails at both ends stay balanced unless one is at least twice the other', () => {
  // A trades 1300-1345 alone at both ends; five more half hours make the wide part in between
  const tails = (lo, hi) => T.shape(T.profile(HH([[1300, 1345], [lo, hi], [lo, hi], [lo, hi], [lo, hi], [lo, hi]]), { row: 1 }));
  assert.deepEqual(tails(1316, 1329), { type: 'D' });      // 16 rows of single prints above, 16 below
  assert.deepEqual(tails(1311, 1327), { type: 'D' });      // 18 above, 11 below: the longer one is not twice the other
  assert.deepEqual(tails(1309, 1327), { type: 'b' });      // 18 above, 9 below
  assert.deepEqual(tails(1318, 1334), { type: 'D' });      // 11 above, 18 below
  assert.deepEqual(tails(1318, 1336), { type: 'P' });      // 9 above, 18 below
});

test('shape: the stem counts from a third of the rows, and only rows with a third of the widest row\'s letters or fewer', () => {
  // six half hours over 1300-1319, the first one alone for k rows above them
  const stem = k => T.shape(T.profile(HH([[1300, 1319 + k], [1300, 1319], [1300, 1319], [1300, 1319], [1300, 1319], [1300, 1319]]), { row: 1 }));
  assert.deepEqual(stem(9), { type: 'D' });       // 9 rows of 29
  assert.deepEqual(stem(10), { type: 'b' });      // 10 rows of 30
  const foot = k => T.shape(T.profile(HH([[1300 - k, 1319], [1300, 1319], [1300, 1319], [1300, 1319], [1300, 1319], [1300, 1319]]), { row: 1 }));
  assert.deepEqual(foot(9), { type: 'D' });       // the same below the wide part
  assert.deepEqual(foot(10), { type: 'P' });
  // the 13 rows above 1319 hold two letters of six (a stem), then three of six (too wide for one)
  const top = n => T.shape(T.profile(HH([0, 1, 2, 3, 4, 5].map(j => [1300, j < n ? 1332 : 1319])), { row: 1 }));
  assert.deepEqual(top(2), { type: 'b' });
  assert.deepEqual(top(3), { type: 'D' });
});

test('shape: a stem is six rows or more: on a narrow day the taper of a bell is not one', () => {
  // a real session of 12 two-rupee rows (TIINDIA, 29 Dec 2026): letters per row from the high down 3 4 5 8 11 13 13 6 3 2 2 1
  const P = T.profile(HH([[1999, 2020.7], [2009.4, 2021], [2006, 2012.9], [2006, 2015.9], [2008.6, 2015.5], [2008.5, 2019.1], [2009.3, 2013.6],
    [2008.9, 2011.8], [2007.8, 2011.2], [2009.3, 2016.6], [2001.4, 2013.9], [2005.5, 2015], [2009.3, 2021.5]]), { row: 2 });
  assert.equal(P.rows.length, 12); assert.equal(P.total, 71);
  assert.deepEqual(T.shape(P), { type: 'D' });
  // six half hours over 1300-1309, the first one alone for k rows below them
  const foot = k => T.shape(T.profile(HH([[1300 - k, 1309], [1300, 1309], [1300, 1309], [1300, 1309], [1300, 1309], [1300, 1309]]), { row: 1 }));
  assert.deepEqual(foot(5), { type: 'D' });      // 5 rows of 15: a third, but under six rows
  assert.deepEqual(foot(6), { type: 'P' });
});

test('shape: two distributions joined by single prints, with the join and each part\'s busiest price', () => {
  const P = T.profile(HH([[1300, 1304], [1300, 1304], [1300, 1304], [1300, 1312], [1310, 1314], [1310, 1314], [1310, 1314]]));
  assert.deepEqual(T.shape(P), { type: 'double', lo: 1305, hi: 1310, pocs: [1302.5, 1312.5] });      // of equally busy rows the one nearer the middle of its part
});

test('shape: thin when no price was traded in more than a third of the half hours', () => {
  const P = T.profile(HH([[1300, 1302], [1302, 1304], [1304, 1306], [1306, 1308], [1308, 1310], [1310, 1312], [1312, 1314], [1314, 1316]]));
  assert.deepEqual(T.shape(P), { type: 'thin' });
});

test('balance: how many sessions before today kept their value over yesterday\'s', () => {
  const va = (val, vah) => ({ val, vah });
  assert.deepEqual(T.balance([va(100, 110), va(104, 112), va(103, 109), va(105, 108)]), { n: 3, lo: 100, hi: 112 });
  assert.deepEqual(T.balance([va(80, 90), va(104, 112), va(103, 109), va(105, 108)]), { n: 2, lo: 103, hi: 112 });
  // an earlier session that overlaps yesterday's value by under half of the smaller one does not count
  assert.deepEqual(T.balance([va(100, 105), va(104, 112), va(103, 109), va(105, 108)]), { n: 2, lo: 103, hi: 112 });
  assert.equal(T.balance([va(120, 130), va(103, 109), va(105, 108)]), null);      // yesterday stands alone
  assert.equal(T.balance([va(103, 109), va(105, 108)]), null);
  assert.equal(T.balance([va(105, 108)]), null);
  assert.equal(T.balance([va(100, 110), null, va(103, 109), va(105, 108)]), null);      // a missing session ends the run
});

test('volume nodes: the heavy prices and the thin ones between them', () => {
  const V = vs => ({ row: 1, rows: vs.map((v, k) => ({ i: 1300 + k, p: 1300 + k, v })) });
  const two = T.nodes(V([1, 2, 5, 9, 5, 2, 1, 1, 2, 6, 10, 6, 2, 1]));
  assert.deepEqual(two.hvn.map(x => x.p), [1303.5, 1310.5]);
  assert.equal(two.lvn.length, 1);
  assert.ok(two.lvn[0].p > 1305 && two.lvn[0].p < 1309, 'the thin price lies between the two heavy ones');
  assert.deepEqual(T.nodes(V([1, 3, 6, 9, 6, 3, 1])), { hvn: [{ p: 1303.5, i: 1303, v: 9 }], lvn: [] });
  // a dip that stays over 60 % of the lower peak does not split one node into two
  const one = T.nodes(V([1, 5, 9, 8, 9, 5, 1]));
  assert.equal(one.hvn.length, 1); assert.equal(one.lvn.length, 0);
  assert.deepEqual(T.nodes(null), { hvn: [], lvn: [] });
  assert.deepEqual(T.nodes(V([])), { hvn: [], lvn: [] });
});

test('half hours carry the open interest at their end and its change', () => {
  const oi = (m0, m1, l, h, a, b) => fill(m0, m1, l, h).map((x, k, all) => ({ ...x, oi: Math.round(a + (b - a) * (k + 1) / all.length) }));
  const per = T.periods([...oi(0, 29, 1300, 1310, 1000, 1100), ...oi(30, 59, 1295, 1305, 1100, 1050)]);
  assert.equal(per[0].oi, 1100); assert.equal(per[0].doi, 97);      // against the first bar's own open interest (1,003)
  assert.equal(per[1].oi, 1050); assert.equal(per[1].doi, -50);
  const none = T.periods(fill(0, 59, 1300, 1310));
  assert.equal(none[0].oi, null); assert.equal(none[0].doi, null);
});

test('build-up: price and open interest together name what a half hour was', () => {
  assert.equal(T.buildup(2, 500, 100000), 'long-buildup');
  assert.equal(T.buildup(2, -500, 100000), 'short-covering');
  assert.equal(T.buildup(-2, 500, 100000), 'short-buildup');
  assert.equal(T.buildup(-2, -500, 100000), 'long-unwinding');
  assert.equal(T.buildup(2, 90, 100000), null);      // under 0.1 % of the open interest: nothing to name
  assert.equal(T.buildup(2, 200, 100000, 0.0025), null);      // a floor of its own, for a whole session
  assert.equal(T.buildup(2, 300, 100000, 0.0025), 'long-buildup');
  assert.equal(T.buildup(0, 500, 100000), null);
  assert.equal(T.buildup(2, null, 100000), null);
  assert.equal(T.buildup(2, 500, 0), null);
});

test('vwap: the session\'s volume-weighted price as the charts draw it, null without volume', () => {
  const a = { m: 0, o: 100, h: 102, l: 98, c: 100, v: 10 }, b = { m: 1, o: 100, h: 106, l: 100, c: 106, v: 30 };
  assert.equal(T.vwap([a]), 100);
  assert.equal(T.vwap([a, b]), 103);      // (100 x 10 + 104 x 30) / 40
  assert.equal(T.vwap([{ ...a, v: 0 }]), null);
  assert.equal(T.vwap([]), null);
});

// ---- after the independent review of the fuller view: a half hour that has only begun says nothing yet ----
test('half hours: one is done once its last minute is stored, and the profile counts those', () => {
  const mins = [...HH([[1300, 1310], [1302, 1308]]), bar(60, 1305, 1305)];      // A and B whole, one print of C
  assert.deepEqual(T.periods(mins).map(q => q.done), [true, true, false]);
  assert.deepEqual(T.periods(HH([[1300, 1310], [1302, 1308]])).map(q => q.done), [true, true]);
  const P = T.profile(mins);
  assert.equal(P.held, 3);
  assert.equal(P.fin, 2);
  const late = T.profile([bar(105, 1300, 1301)]);      // a session whose stored bars are one bar of D
  assert.equal(late.held, 1);
  assert.equal(late.fin, 0);
});

test('one-time framing: the half hour still forming never lengthens a run, but a new low or high in it ends one', () => {
  const up = [[1300, 1310], [1302, 1312], [1304, 1314]];      // each low above the one before
  assert.deepEqual(T.otf(T.periods([...HH(up.slice(0, 2)), bar(60, 1306, 1306)])), { dir: null, n: 0, from: null });      // A, B and one print of C: one comparison
  assert.deepEqual(T.otf(T.periods([...HH(up), bar(90, 1308, 1308)])), { dir: 'up', n: 2, from: 'A' });      // the print of D holds, and is not counted
  assert.deepEqual(T.otf(T.periods([...HH(up), bar(90, 1303, 1303)])), { dir: null, n: 0, from: null });      // D has already gone under C's low
  const dn = [[1304, 1314], [1302, 1312], [1300, 1310]];
  assert.deepEqual(T.otf(T.periods([...HH(dn), bar(90, 1305, 1305)])), { dir: 'down', n: 2, from: 'A' });
  assert.deepEqual(T.otf(T.periods([...HH(dn), bar(90, 1311, 1311)])), { dir: null, n: 0, from: null });      // D has already gone over C's high
});

test('shape: nothing until four half hours are finished, however many have begun', () => {
  const three = [[1300, 1310], [1302, 1308], [1303, 1307]];
  assert.equal(T.shape(T.profile([...HH(three), bar(90, 1305, 1305)])), null);      // 10:45, the first print of D
  assert.equal(T.shape(T.profile([...HH(three), ...fill(90, 118, 1303, 1307)])), null);      // 11:13: D is a minute short
  assert.deepEqual(T.shape(T.profile([...HH(three), ...fill(90, 119, 1303, 1307)])), { type: 'D' });
  assert.equal(T.shape(T.profile([bar(105, 1300, 1301)])), null);      // stored bars that begin at 11:00: one bar is not a thin day
});

test('opening type: nothing when the stored bars begin after the first five minutes', () => {
  assert.equal(T.openType(path1([[20, 1300], [45, 1310]])), null);
  assert.equal(T.openType(path1([[5, 1300], [45, 1310]])), null);
  assert.deepEqual(T.openType(path1([[4, 1300], [45, 1310]])), { type: 'drive', dir: 'up', done: true });
});

test('volume nodes: each one names its row, also where a row is one paisa', () => {
  const rows = [10.78, 10.79, 10.80, 10.81, 10.82, 10.83, 10.84, 10.85].map((p, k) => ({ i: Math.round(p * 100), p, v: [5, 20, 90, 10, 1, 1, 70, 8][k] }));
  const N = T.nodes({ row: 0.01, rows });
  assert.deepEqual(N.hvn.map(q => q.i), [1080, 1084]);
  assert.deepEqual(N.lvn.map(q => q.i), [1082]);
  assert.deepEqual(N.hvn.map(q => q.v), [90, 70]);
});

test('half hours: the last one of the session (M, 15:15 to 15:30) holds fifteen minutes and is done once 15:29 is stored', () => {
  const rise = Array.from({ length: 12 }, (_, j) => [1300 + j * 2, 1310 + j * 2]);      // A to L, every low above the one before
  const full = [...HH(rise), ...fill(360, 374, 1324, 1334)], short = [...HH(rise), ...fill(360, 373, 1324, 1334)];
  assert.equal(T.periods(full)[12].done, true);
  assert.equal(T.periods(short)[12].done, false);
  assert.equal(T.profile(full).fin, 13);
  assert.equal(T.profile(short).fin, 12);
  assert.deepEqual(T.otf(T.periods(full)), { dir: 'up', n: 12, from: 'A' });      // at the close M is a comparison like the others
  assert.deepEqual(T.otf(T.periods(short)), { dir: 'up', n: 11, from: 'A' });
});

test('half hours: the bar at the clock\'s own minute is a placeholder (stub) and does not finish a half hour', () => {
  const AB = HH([[1300, 1310], [1302, 1308]]), stub = m => bar(m, 1305, 1305, { stub: true, v: 0 });
  assert.deepEqual(T.periods([...AB.slice(0, 59), stub(59)]).map(q => q.done), [true, false]);      // 10:14: B's last minute has only begun
  assert.deepEqual(T.periods(AB).map(q => q.done), [true, true]);                                   // the same minute, stored whole
  assert.deepEqual(T.periods([...AB, stub(60)]).map(q => q.done), [true, true, false]);             // 10:15: B is whole, C has begun
  assert.equal(T.profile([...AB.slice(0, 59), stub(59)]).fin, 1);
  assert.equal(T.profile([...AB, stub(60)]).fin, 2);
  const rise = Array.from({ length: 12 }, (_, j) => [1300 + j * 2, 1310 + j * 2]);
  assert.equal(T.periods([...HH(rise), ...fill(360, 373, 1324, 1334), stub(374)])[12].done, false);      // 15:29 in a replay
  assert.equal(T.profile([stub(0)]).fin, 0);
});
