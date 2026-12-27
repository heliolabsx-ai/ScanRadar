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

test('the row is about 0.07 % of the price, on a 1 / 2 / 2.5 / 5 ladder, never under one tick', () => {
  assert.equal(T.rowSize(40), 0.05);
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

test('ends: one half hour alone is a tail at both ends, and no profile gives none', () => {
  const E = T.ends(T.profile(fill(0, 20, 100, 102.5), { row: 1 }));
  assert.equal(E.high.poor, false); assert.equal(E.low.poor, false); assert.equal(E.high.tail, 3); assert.equal(E.low.tail, 3);
  assert.equal(T.ends(null), null);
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
