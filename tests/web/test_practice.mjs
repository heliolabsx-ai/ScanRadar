import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const here = path.dirname(fileURLToPath(import.meta.url));
(0, eval)(readFileSync(path.join(here, '../../web/practice.js'), 'utf8'));
const P = globalThis.ScanPractice;
const S = { capital: 500000, max_loss: 2000, day_loss: 6000, max_trades: 5, position_cap: 0.6, product: 'intraday', flat_by: '15:20' };

// bars from rows of [minute, o, h, l, c]
const B = rows => { const out = []; rows.forEach(([m, o, h, l, c]) => { out[m] = { o, h, l, c, v: 100 }; }); return out; };
const ses = (trades, t = 0, flatM = 365) => ({ t, flatM, trades, done: false, costPct: 0.10 });
const long = (o = {}) => P.open({ id: 'a', sym: 'X', side: 'long', shares: 100, entry: 100, m: 0, stop: 99, target: 102, ...o });
const short = (o = {}) => P.open({ id: 'b', sym: 'X', side: 'short', shares: 100, entry: 100, m: 0, stop: 101, target: 98, ...o });

test('clock: minutes count from 09:15', () => {
  assert.equal(P.hhmm(0), '09:15'); assert.equal(P.hhmm(365), '15:20'); assert.equal(P.toMin('09:20'), 5); assert.equal(P.toMin('15:20'), 365);
});

test('bars: the API candles by minute, a missing minute stays a hole', () => {
  const b = P.bars([{ ts: '2026-12-04T09:15:00+05:30', o: 10, h: 11, l: 9, c: 10.5, v: 5 }, { ts: '2026-12-04T09:17:00+05:30', o: 10.6, h: 10.8, l: 10.4, c: 10.7, v: 7 }]);
  assert.deepEqual(b[0], { o: 10, h: 11, l: 9, c: 10.5, v: 5 }); assert.equal(b[1], undefined); assert.equal(b[2].c, 10.7);
});

test('priceAt: the open of the clock minute, else the last close before it, null before the first trade', () => {
  const b = B([[0, 100, 101, 99, 100.5], [2, 100.7, 101, 100, 100.2]]);
  assert.equal(P.priceAt(b, 0), 100); assert.equal(P.priceAt(b, 1), 100.5); assert.equal(P.priceAt(b, 2), 100.7); assert.equal(P.priceAt(b, 9), 100.2);
  assert.equal(P.priceAt(B([[3, 5, 5, 5, 5]]), 2), null);
});

test('levelsAt: the day so far never reads the bar of the clock minute beyond its open', () => {
  const b = B([[0, 100, 103, 99, 101], [1, 101, 108, 90, 107]]);
  const L = P.levelsAt(b, 1);
  assert.equal(L.px, 101); assert.equal(L.hi, 103); assert.equal(L.lo, 99);
  assert.ok(Math.abs(L.vwap - 101) < 1e-9);
  assert.deepEqual(P.levelsAt(b, 0), { px: 100, hi: 100, lo: 100, vwap: null });
});

test('plan: stop on the losing side, target on the winning side, target optional', () => {
  assert.equal(P.plan('long', 100, 99, 102).rr, 2);
  assert.equal(P.plan('long', 100, 99, null).ok, true);
  assert.match(P.plan('long', 100, 100, 102).why, /stop below/);
  assert.match(P.plan('short', 100, 99, 98).why, /stop above/);
  assert.match(P.plan('long', 100, 99, 99.5).why, /target must be above/);
  assert.match(P.plan('short', 100, 101, 100.5).why, /target must be below/);
  assert.equal(P.plan('long', null, 99, 102).why, 'no price yet'); assert.equal(P.plan('long', 100, null, 102).why, 'set a stop');
});

test('long: the stop first, booked at the touching bar close', () => {
  const s = ses([long()]);
  const ev = P.advance(s, { X: B([[0, 100, 100.5, 99.5, 100.2], [1, 100.2, 100.4, 98.9, 99.1], [2, 99, 103, 99, 103]]) }, 3);
  assert.deepEqual(ev, [{ m: 2, id: 'a', sym: 'X', reason: 'stop', px: 99 }]);
  const t = s.trades[0];
  assert.equal(t.exit, 99); assert.equal(t.exitM, 2); assert.equal(t.gross, -100); assert.equal(t.cost, 10); assert.equal(t.net, -110); assert.equal(t.r, -1.1); assert.equal(t.pct, -1);
  assert.equal(s.t, 3); assert.equal(s.done, false);
});

test('long: the target first; the entry minute itself counts', () => {
  const s = ses([long()]);
  const ev = P.advance(s, { X: B([[0, 100, 102.3, 99.4, 102]]) }, 1);
  assert.equal(ev[0].reason, 'target'); assert.equal(ev[0].m, 1);
  const t = s.trades[0];
  assert.equal(t.exit, 102); assert.equal(t.gross, 200); assert.equal(t.net, 190); assert.equal(t.r, 1.9); assert.equal(t.mfe, 2);
  assert.ok(Math.abs(t.mae - 0.6) < 1e-9);
});

test('a bar touching both levels counts as the stop', () => {
  const s = ses([long(), short({ sym: 'Y' })]);
  P.advance(s, { X: B([[0, 100, 102.5, 98.5, 101]]), Y: B([[0, 100, 101.5, 97.5, 99]]) }, 1);
  assert.deepEqual(s.trades.map(t => t.reason), ['stop', 'stop']);
});

test('a bar that opens beyond the stop fills at its open', () => {
  const s = ses([long(), short({ sym: 'Y' })]);
  P.advance(s, { X: B([[0, 100, 100.2, 99.5, 99.6], [1, 98.4, 98.6, 98, 98.2]]), Y: B([[0, 100, 100.5, 99.8, 100.4], [1, 101.7, 102, 101.5, 101.6]]) }, 2);
  assert.equal(s.trades[0].exit, 98.4); assert.equal(s.trades[0].gross, -160);
  assert.equal(s.trades[1].exit, 101.7); assert.equal(s.trades[1].gross, -170);
});

test('short: mirror of the long', () => {
  const s = ses([short()]);
  P.advance(s, { X: B([[0, 100, 100.6, 99.2, 99.4], [1, 99.4, 99.5, 97.9, 98.1]]) }, 2);
  const t = s.trades[0];
  assert.equal(t.reason, 'target'); assert.equal(t.exit, 98); assert.equal(t.gross, 200); assert.equal(t.net, 190); assert.equal(t.exitM, 2);
});

test('a trade is not run against bars before its entry minute', () => {
  const s = ses([long({ m: 2 })]);
  const ev = P.advance(s, { X: B([[0, 100, 100, 90, 95], [1, 95, 99.5, 94, 99.4], [2, 100, 100.5, 99.5, 100.3]]) }, 3);
  assert.deepEqual(ev, []); assert.equal(s.trades[0].exit, null);
});

test('a missing minute moves the clock and nothing else', () => {
  const s = ses([long()]);
  assert.deepEqual(P.advance(s, { X: B([[0, 100, 100.5, 99.5, 100.2], [3, 100, 100.2, 99.9, 100]]) }, 3), []);
  assert.equal(s.t, 3);
});

test('flat-by: whatever is open closes at the last close before it, the clock stops there, the session is done', () => {
  const s = ses([long({ target: null })], 0, 3);
  const ev = P.advance(s, { X: B([[0, 100, 100.5, 99.5, 100.2], [1, 100.2, 100.9, 100.1, 100.8], [3, 150, 150, 150, 150]]) }, 20);
  assert.deepEqual(ev, [{ m: 3, id: 'a', sym: 'X', reason: 'flat', px: 100.8 }]);
  assert.equal(s.t, 3); assert.equal(s.done, true); assert.equal(s.trades[0].gross, 80);
  assert.deepEqual(P.advance(s, { X: [] }, 99), []);
});

test('the clock never moves back', () => {
  const s = ses([], 10);
  P.advance(s, {}, 4); assert.equal(s.t, 10);
});

test('amend: the stop stays on the losing side of the price now; a wider stop is marked', () => {
  const t = long();
  assert.equal(P.amend(t, 5, 101, 100, 103), ''); assert.equal(t.stop, 100); assert.equal(t.stop0, 99); assert.equal(t.target, 103);
  assert.deepEqual(t.edits, [{ m: 5, stop: 100, target: 103, wider: false }]);
  assert.match(P.amend(t, 6, 101, 101.5, 103), /stop below/);
  assert.equal(P.amend(t, 7, 101, 98, 103), ''); assert.equal(t.edits[1].wider, true);
  assert.equal(P.amend(t, 8, 101, 98, 103), ''); assert.equal(t.edits.length, 2);
  assert.equal(P.amend(t, 9, 101, 98, undefined), ''); assert.equal(t.target, null);
});

test('a stop moved past the entry closes in profit and R stays on the first stop', () => {
  const s = ses([long({ target: null })]);
  P.advance(s, { X: B([[0, 100, 101.6, 99.8, 101.5]]) }, 1);
  P.amend(s.trades[0], 1, 101.5, 101, null);
  P.advance(s, { X: B([[0, 100, 101.6, 99.8, 101.5], [1, 101.5, 101.6, 100.9, 101]]) }, 2);
  const t = s.trades[0];
  assert.equal(t.reason, 'stop'); assert.equal(t.exit, 101); assert.equal(t.gross, 100); assert.equal(t.r, 0.9);
});

test('mark: an open trade at the price on the screen', () => {
  assert.deepEqual(P.mark(long(), 100.5), { gross: 50, r: 0.5 });
  assert.deepEqual(P.mark(short(), 100.5), { gross: -50, r: -0.5 });
  assert.deepEqual(P.mark(long(), null), { gross: 0, r: 0 });
});

test('after: what the day did once the trade was closed', () => {
  const b = B([[0, 100, 100.4, 99.8, 100.3], [1, 100.3, 100.6, 100.2, 100.5], [2, 100.5, 101.2, 100.4, 101], [3, 101, 102.4, 100.9, 102.2], [4, 102.2, 102.3, 101, 101.4]]);
  const t = long(); P.close(t, 100.5, 2, 'manual');
  assert.deepEqual(P.after(t, b, 5), { bestR: 2.4, bestM: 3, endR: 1.4, held: { reason: 'target', m: 4, r: 2 } });
  const st = long(); P.close(st, 99, 1, 'stop');
  const a2 = P.after(st, b, 5); assert.equal(a2.held, null); assert.equal(a2.bestR, 2.4); assert.equal(a2.endR, 1.4);
  const fl = long({ target: 110 }); P.close(fl, 100.5, 2, 'manual');
  assert.deepEqual(P.after(fl, b, 5).held, { reason: 'flat', m: 5, r: 1.4 });
  assert.equal(P.after(long(), b, 5), null);
});

test('ledger: open risk at the present stop, realised after costs, the gate closes on trades or on room', () => {
  const a = long(), b2 = long({ id: 'c', sym: 'Y' }), c = long({ id: 'd', sym: 'Z' });
  P.close(b2, 99, 3, 'stop'); P.close(c, 102, 4, 'target');
  const L = P.ledger([a, b2, c], S);
  assert.deepEqual(L, { committed: 100, realised: 80, realised_losses: 110, taken: 3, open: { X: '09:15' }, gate_state: 'OPEN', room_inr: 5790 });
  P.amend(a, 5, 101, 100, 102); assert.equal(P.ledger([a], S).committed, 0);
  assert.equal(P.ledger([a, a, a, a, a], S).gate_state, 'CLOSED');
  assert.equal(P.ledger([a], { ...S, day_loss: 1500 }).gate_state, 'CLOSED');
});

test('gate: what cannot be placed first (no shares, already in the stock), then the day rules he may break (max trades, day risk)', () => {
  const p = { sym: 'X', shares: 10, risk_inr: 500, limited_by: 'max_loss' }, st = { taken: 0, committed: 0, realised_losses: 0, open: {} };
  assert.deepEqual(P.gate(p, st, S), { state: 'PASS', reason: '', hard: false });
  assert.deepEqual(P.gate(p, { ...st, taken: 5 }, S), { state: 'BLOCK', reason: '5 trades today', hard: false });
  assert.deepEqual(P.gate(p, { ...st, committed: 4000, realised_losses: 1600 }, S), { state: 'BLOCK', reason: '₹5,600 of ₹6,000 day risk committed', hard: false });
  assert.deepEqual(P.gate({ ...p, shares: 0, risk_inr: 0, limited_by: 'position_cap' }, st, S), { state: 'BLOCK', reason: 'position cap leaves no shares', hard: true });
  assert.deepEqual(P.gate(p, { ...st, open: { X: '10:05' } }, S), { state: 'BLOCK', reason: 'already in X since 10:05', hard: true });
  // a day rule is spent AND the order cannot be placed: the reason shown is the one that stops it
  assert.deepEqual(P.gate({ ...p, shares: 0, risk_inr: 0, limited_by: 'max_loss' }, { ...st, taken: 5 }, S), { state: 'BLOCK', reason: 'max loss leaves no shares', hard: true });
  assert.deepEqual(P.gate(p, { ...st, taken: 5, open: { X: '10:05' } }, S), { state: 'BLOCK', reason: 'already in X since 10:05', hard: true });
  assert.deepEqual(P.gate(p, { ...st, taken: 5, committed: 6000 }, S), { state: 'BLOCK', reason: '5 trades today', hard: false });
});

test('report: the whole, each side, how trades ended, rules broken; an open trade is left out', () => {
  const a = long(), b2 = short({ id: 'c' }), c = long({ id: 'd', broke: '5 trades today' }), d = long({ id: 'e' });
  P.close(a, 102, 3, 'target'); P.close(b2, 101, 4, 'stop'); P.close(c, 100.5, 5, 'manual'); P.amend(c, 2, 100.2, 98.5, 102);
  const R = P.report([a, b2, c, d]);
  assert.equal(R.all.n, 3); assert.equal(R.all.wins, 2); assert.equal(R.all.winPct, 67); assert.equal(R.all.net, 190 - 110 + 40); assert.equal(R.all.cost, 30);
  assert.equal(R.long.n, 2); assert.equal(R.long.net, 230); assert.equal(R.long.avgR, 1.15); assert.equal(R.short.n, 1); assert.equal(R.short.winPct, 0); assert.equal(R.short.avgLossR, -1.1);
  assert.deepEqual(R.reasons, { target: 1, stop: 1, manual: 1, flat: 0 }); assert.equal(R.broke, 1); assert.equal(R.widened, 1);
  assert.equal(P.report([]).all.winPct, null);
});

test('lifetime: every finished session together', () => {
  const a = long(), b2 = short({ id: 'c' }); P.close(a, 102, 3, 'target'); P.close(b2, 98, 4, 'target');
  const L = P.lifetime([{ trades: [a] }, { trades: [b2] }, { trades: [] }]);
  assert.equal(L.sessions, 3); assert.equal(L.all.n, 2); assert.equal(L.long.n, 1); assert.equal(L.short.n, 1); assert.equal(L.all.net, 380);
});

test('record: a finished session as the server keeps it, without what only the running page needs', () => {
  const tr = long(); P.close(tr, 102, 3, 'target');
  const ses = { id: 's1', day: '2026-11-27', t: 365, flatM: 365, settings: S, costPct: 0.1, trades: [tr], done: true, review: true, unsent: true,
    startedAt: '2026-12-05T10:00:00.000Z', endedAt: '2026-12-05T10:40:00.000Z', endM: 365 };
  assert.deepEqual(P.record(ses), { id: 's1', day: '2026-11-27', startedAt: '2026-12-05T10:00:00.000Z', endedAt: '2026-12-05T10:40:00.000Z', endM: 365, settings: S, trades: [tr] });
});

test('history: the server record plus the sessions it has not taken yet, the last finished first', () => {
  const s = (id, endedAt) => ({ id, endedAt, trades: [] });
  const H = P.history([s('a', '2026-12-01T10:00:00.000Z'), s('b', '2026-12-03T10:00:00.000Z')], [s('c', '2026-12-02T10:00:00.000Z'), s('b', '2026-12-03T10:00:00.000Z')]);
  assert.deepEqual(H.map(x => x.id), ['b', 'c', 'a']);
  assert.equal(H[0].unsent, undefined); assert.equal(H[1].unsent, true);      // b is on the server: its copy in this browser is done with
  assert.deepEqual(P.history(null, null), []);
  assert.deepEqual(P.history(null, [s('z', '2026-12-04T10:00:00.000Z')]).map(x => [x.id, x.unsent]), [['z', true]]);      // the server did not answer
});

test('outbox: what the browser stores joined with what this tab holds, one record added or dropped', () => {
  const s = (id, endedAt) => ({ id, endedAt, trades: [] });
  const a = s('a', '2026-12-01T10:00:00.000Z'), b = s('b', '2026-12-02T10:00:00.000Z'), c = s('c', '2026-12-03T10:00:00.000Z');
  assert.deepEqual(P.outbox([a], [b], c).map(x => x.id), ['c', 'b', 'a']);            // another tab's waiting session (a) is never written over
  assert.deepEqual(P.outbox([a, b], [b], null, 'b').map(x => x.id), ['a']);           // sent: gone from the store and from this tab
  assert.equal(P.outbox([a], [a], { ...a, endM: 5 })[0].endM, 5);                     // the same id again replaces
  assert.deepEqual(P.outbox(null, null), []);
  assert.deepEqual(P.outbox([{ id: 'x' }, null, 7, a], 'junk').map(x => x.id), ['a']);   // what is not a session is left out
});

test('playable: a stored day is a session only with an hour of bars inside market hours', () => {
  const run = (n, from = 0) => B(Array.from({ length: n }, (_, i) => [from + i, 100, 101, 99, 100]));
  assert.equal(P.playable(run(360)), true);                       // a backfilled day: 09:15 to 15:14
  assert.equal(P.playable(run(60)), true);
  assert.equal(P.playable(run(59)), false);
  assert.equal(P.playable(B([[127, 100, 100, 100, 100]])), false);     // a market holiday: one stray minute at 11:22
  assert.equal(P.playable(run(90, 540)), false);                  // bars after the close are not a session (an evening session)
  assert.equal(P.playable([]), false); assert.equal(P.playable(null), false);
  assert.equal(P.playable(run(30), 30), true);                    // the floor can be given
});
