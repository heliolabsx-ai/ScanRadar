// Checks of the Watchlist page's pure helpers (web/watchlist.js): node --test tests/web/test_watchlist.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis;
await import('../../web/watchlist.js');
const W = globalThis.ScanWL;

// A stock whose 1-minute closes move in straight lines between [minute, price] points; every bar opens at the close before it.
function stock(o) {
  const n = 375, pts = o.path, c = new Array(n);
  for (let i = 0; i < n; i++) {
    let a = pts[0], b = pts[pts.length - 1];
    for (let j = 0; j < pts.length - 1; j++) if (i >= pts[j][0] && i <= pts[j + 1][0]) { a = pts[j]; b = pts[j + 1]; break; }
    c[i] = b[0] === a[0] ? a[1] : a[1] + (b[1] - a[1]) * (i - a[0]) / (b[0] - a[0]);
  }
  const op = c.map((v, i) => (i ? c[i - 1] : c[0]));
  return W.prep({ s: 'TEST', sec: 'AUTO', pc: o.pc, ph: o.ph, pl: o.pl, av: 1000, poi: 0, U: 2, F: 2, hu: [], hd: [],
    o: op, h: c.map((v, i) => Math.max(v, op[i])), l: c.map((v, i) => Math.min(v, op[i])), c, v: c.map((v, i) => 100 + i), oi: c.map(() => 0) });
}
const row = o => W.asTrade(Object.assign({ s: 'TEST', origin: 'live', rr: 1, sh: 10, risk: 300, gate: 'PASS', odds: [48, 29, 'edge'], past: ['t', 's'], hit: null, x: null, xp: null }, o));
const note = (col, m) => W.asTrade({ ref: 'alert:n' + m, col, m, s: 'TEST', side: col === 'pdh_brk' ? 'short' : 'long', setup: col === 'pdh_brk' ? 'PDH break' : 'PDL break', origin: 'live', px: 0, stop: null, tgt: null });
const IO = { fire: 5 };
const of = (S, k, E) => W.tickets(S, W.at(S, k), Object.assign({ rows: [], pats: [], why: null }, E), IO);

test('an alarm is a ticket from its minute: open, with its entry, stop and target', () => {
  const S = stock({ pc: 3406, ph: 3436, pl: 3358, path: [[0, 3410], [60, 3450], [70, 3433], [374, 3440]] });
  const E = { rows: [row({ ref: 'alert:1', col: 'pdh_fade', m: 70, side: 'short', setup: 'PDH fade', px: 3433, stop: 3462.6, tgt: 3406, rr: 0.91, sh: 11, risk: 326, hit: 'stop', x: 217, xp: 3462.6 })] };
  assert.deepEqual(of(S, 69, E), []);
  const list = of(S, 100, E);
  assert.equal(list.length, 1);
  const t = list[0];
  assert.deepEqual([t.id, t.kind, t.name, t.long, t.board], ['alert:1', 'trade', 'PDH fade', false, true]);
  assert.deepEqual([t.m, t.entry, t.stop, t.tgt, t.tl], [70, 3433, 3462.6, 3406, 'target']);
  assert.deepEqual([t.state, t.x, t.sh, t.risk, t.gate, t.rr], ['open', null, 11, 326, 'PASS', 0.91]);
  assert.ok(Math.abs(t.g - (1 - W.at(S, 100).px / 3433) * 100) < 1e-9);
});

test('a trade that touched its stop reads closed, with the exit minute, the exit price and the result', () => {
  const S = stock({ pc: 3406, ph: 3436, pl: 3358, path: [[0, 3410], [60, 3450], [70, 3433], [374, 3440]] });
  const E = { rows: [row({ ref: 'alert:1', col: 'pdh_fade', m: 70, side: 'short', setup: 'PDH fade', px: 3433, stop: 3462.6, tgt: 3406, hit: 'stop', x: 217, xp: 3462.6 })] };
  assert.equal(of(S, 216, E)[0].state, 'open');
  const t = of(S, 217, E)[0];
  assert.deepEqual([t.state, t.x, t.xp], ['stop', 217, 3462.6]);
  assert.ok(Math.abs(t.g - (1 - 3462.6 / 3433) * 100) < 1e-9);
});

test('the list reads open trades first (newest first), then the plans still waiting, then closed trades (newest first)', () => {
  const S = stock({ pc: 2500, ph: 2520, pl: 2450, path: [[0, 2490], [20, 2530], [374, 2530]] });
  const p = { id: 4, s: 'TEST', kind: 'bull_flag', side: 'long', f: 60, t: null, neck: 2540, entry: null, stop: 2522, t1: 2560, t2: 2580, score: 5, conf: 40, confn: 90, st: [[60, 'forming']], pts: [], res: null, row: null };
  const E = { rows: [
    row({ ref: 'alert:1', col: 'io_long', m: 5, side: 'long', setup: 'Inside open long', px: 2500, stop: 2488, tgt: 2520, hit: 'target', x: 12, xp: 2520, star: true, rank: 1, of: 20 }),
    row({ ref: 'alert:2', col: 'scan:B0101', m: 8, side: 'long', setup: 'B0101', px: 2505, stop: 2480, tgt: 2555, hit: 'none', x: 365, xp: 2530 }),
    note('pdh_brk', 20),
    row({ ref: 'alert:3', col: 'scan:PDL 10:05 short', m: 50, side: 'short', setup: 'PDL 10:05 short', px: 2530, stop: 2568, tgt: 2454, hit: 'none', x: 365, xp: 2530 }),
    row({ ref: 'alert:4', col: 'scan:X', m: 30, side: 'long', setup: 'X', px: 2530, stop: 2525, tgt: 2531, hit: 'stop', x: 40, xp: 2525 }),
  ], pats: [p] };
  const list = of(S, 100, E);
  assert.deepEqual(list.map(t => t.id), ['alert:3', 'alert:2', 'w:pdhf', 'w:p:4', 'alert:4', 'alert:1']);
  assert.deepEqual(list.map(t => t.kind), ['trade', 'trade', 'wait', 'wait', 'trade', 'trade']);
  assert.equal(list[5].name, 'Inside open ★');
});

test('after a 5-minute close above PDH a fade is a waiting plan: entry on a close back below the line, stop at the day\'s high so far, target the previous close', () => {
  const S = stock({ pc: 2000, ph: 2020, pl: 1980, path: [[0, 2005], [20, 2030], [374, 2030]] });
  const E = { rows: [note('pdh_brk', 15)] };
  assert.deepEqual(of(S, 14, E), []);
  const t = of(S, 30, E)[0];
  assert.deepEqual([t.id, t.kind, t.name, t.long, t.dir, t.level, t.what], ['w:pdhf', 'wait', 'PDH fade', false, 'below', 2020, 'PDH']);
  assert.deepEqual([t.stop, t.stopNote, t.tgt, t.tgtNote, t.tl], [2030, 'day high so far', 2000, 'previous close', 'target']);
  assert.ok(Math.abs(t.rr - 2) < 1e-9);                                   // from the line: (2020 - 2000) / (2030 - 2020)
  assert.deepEqual([t.ok, t.armed, t.need], [true, true, null]);
  assert.equal(t.since, 15);
});

test('a fade plan says what is still missing: the run past the line, or a close beyond the line again', () => {
  const small = stock({ pc: 2000, ph: 2020, pl: 1980, path: [[0, 2005], [20, 2024], [374, 2024]] });
  const a = of(small, 30, { rows: [note('pdh_brk', 15)] })[0];
  assert.equal(a.ok, false);
  assert.match(a.need, /0\.3 %/);
  assert.match(a.need, /0\.20 %/);                                       // the run so far: 2024 / 2020 - 1
  const back = stock({ pc: 2000, ph: 2020, pl: 1980, path: [[0, 2005], [20, 2024], [30, 2015], [374, 2015]] });
  const b = of(back, 40, { rows: [note('pdh_brk', 15)] })[0];
  assert.equal(b.armed, false);                                          // the last 5-minute bar closed back under the line without an alarm
});

test('a PDL fade plan mirrors it and exists only before 11:00', () => {
  const S = stock({ pc: 2000, ph: 2020, pl: 1980, path: [[0, 1990], [10, 1955], [374, 1955]] });
  const E = { rows: [note('pdl_brk', 5)] };
  const t = of(S, 20, E)[0];
  assert.deepEqual([t.id, t.long, t.dir, t.level, t.what, t.stop, t.stopNote, t.tgt], ['w:pdlf', true, 'above', 1980, 'PDL', 1955, 'day low so far', 2000]);
  assert.ok(Math.abs(t.rr - 0.8) < 1e-9);
  assert.equal(t.ok, true);
  assert.deepEqual(of(S, 105, E), []);
});

test('a forming pattern is a waiting plan with its neckline, stop and T1, all fixed when it formed', () => {
  const S = stock({ pc: 2000, ph: 2060, pl: 1960, path: [[0, 2000], [374, 2004]] });
  const p = { id: 7, s: 'TEST', kind: 'double_bottom', side: 'long', f: 85, t: 120, neck: 2010, entry: 2011, stop: 1995, t1: 2025, t2: 2030, score: 6, conf: 66, confn: 120,
    st: [[85, 'forming'], [120, 'triggered']], pts: [[25, 1996], [70, 1995]], res: null, row: null };
  assert.deepEqual(of(S, 84, { pats: [p] }), []);
  const t = of(S, 100, { pats: [p] })[0];
  assert.deepEqual([t.id, t.kind, t.name, t.long, t.dir, t.level, t.what], ['w:p:7', 'wait', 'Double bottom', true, 'above', 2010, 'neckline']);
  assert.deepEqual([t.stop, t.tgt, t.tl, t.since], [1995, 2025, 'T1', 85]);
  assert.ok(Math.abs(t.rr - 1) < 1e-9);
  assert.equal(t.pts, p.pts);
  assert.equal(t.short, 'Dbl bottom');                                    // the short name for a one-line row
});

test('a triggered pattern is one trade: the board row when it rang, the pattern itself when it did not', () => {
  const S = stock({ pc: 2000, ph: 2060, pl: 1960, path: [[0, 2000], [119, 2011], [374, 2015]] });
  const p = { id: 7, s: 'TEST', kind: 'double_bottom', side: 'long', f: 85, t: 120, neck: 2010, entry: 2011, stop: 1995, t1: 2025, t2: 2030, score: 6, conf: 66, confn: 120,
    st: [[85, 'forming'], [120, 'triggered']], pts: [[25, 1996], [70, 1995]] };
  p.res = W.patResult(S, p, 365);
  const r = row({ ref: 'pattern:TEST|double_bottom|x', col: 'pat', m: 120, side: 'long', setup: 'double_bottom', px: 2011, stop: 1995, tgt: 2025, hit: 'none', x: 365, xp: 2015 });
  const rang = of(S, 130, { rows: [r], pats: [Object.assign({}, p, { row: r })] });
  assert.equal(rang.length, 1);
  assert.deepEqual([rang[0].id, rang[0].kind, rang[0].name, rang[0].tl, rang[0].board, rang[0].entry], ['pattern:TEST|double_bottom|x', 'trade', 'Double bottom', 'T1', true, 2011]);
  const quiet = of(S, 130, { pats: [Object.assign({}, p, { row: null })] });
  assert.equal(quiet.length, 1);
  assert.deepEqual([quiet[0].id, quiet[0].kind, quiet[0].name, quiet[0].tl, quiet[0].board, quiet[0].m, quiet[0].state], ['p:7', 'trade', 'Double bottom', 'T1', false, 120, 'open']);
  assert.equal(quiet[0].sh, undefined);
  assert.deepEqual([rang[0].short, quiet[0].short], ['Dbl bottom', 'Dbl bottom']);
});

test('before 09:20 an inside stock above ₹2,000 has an Inside open plan by its VWAP side; after 09:20 it has none without an alarm', () => {
  const S = stock({ pc: 2500, ph: 2550, pl: 2450, path: [[0, 2500], [4, 2510], [374, 2510]] });
  const sn = W.at(S, 3), t = W.tickets(S, sn, { rows: [], pats: [], why: null }, IO)[0];
  assert.deepEqual([t.id, t.kind, t.name, t.long, t.level, t.tgt, t.tgtNote], ['w:io', 'wait', 'Inside open', true, null, 2550, 'PDH']);
  assert.equal(t.stop, sn.lo);
  assert.equal(t.stopNote, 'low so far');                                     // the first five minutes are still running
  assert.deepEqual(of(S, 6, {}), []);
  const cheap = stock({ pc: 1500, ph: 1550, pl: 1450, path: [[0, 1500], [374, 1510]] });
  assert.deepEqual(of(cheap, 3, {}), []);
});

test('5-minute bars to the clock: the forming minute moves the bar, and only complete minutes count as volume', () => {
  const S = stock({ pc: 2000, ph: 2060, pl: 1960, path: [[0, 2000], [374, 2374]] });
  const sn = W.at(S, 7.5), b = W.bars5(S, sn);
  assert.equal(b.length, 2);
  assert.deepEqual([b[0].j, b[0].o, b[0].c, b[0].v], [0, S.o[0], S.c[4], 100 + 101 + 102 + 103 + 104]);
  assert.deepEqual([b[1].j, b[1].o, b[1].c, b[1].v], [1, S.o[5], sn.px, 105 + 106]);
  assert.equal(b[1].h, sn.px);                                           // a rising stock: the high of the forming bar is the price now
});

test('a board pattern row belongs to the pattern named in its ref, also when two patterns trigger in the same minute', () => {
  const rows = [row({ ref: 'pattern:TEST|triple_bottom|12:20', col: 'pat', m: 285, side: 'long', setup: 'Triple bottom', px: 2499.1, stop: 2464, tgt: 2529.8 }),
    row({ ref: 'alert:9', col: 'scan:B0101', m: 285, side: 'long', setup: 'B0101', px: 2499, stop: 2480, tgt: 2540 })];
  const triple = { s: 'TEST', kind: 'triple_bottom', f: 185, t: 285 }, range = { s: 'TEST', kind: 'range_break_long', f: 245, t: 285 }, older = { s: 'TEST', kind: 'triple_bottom', f: 110, t: 285 };
  assert.equal(W.patRow(rows, triple), rows[0]);
  assert.equal(W.patRow(rows, range), null);
  assert.equal(W.patRow(rows, older), null);
});

test('in each group an alarm that rang comes before a pattern trigger that did not', () => {
  const S = stock({ pc: 2000, ph: 2060, pl: 1960, path: [[0, 2000], [374, 2004]] });
  const quiet = { id: 9, s: 'TEST', kind: 'orb_long', side: 'long', f: 40, t: 40, neck: 2001, entry: 2001, stop: 1990, t1: 2030, t2: 2040, score: 4, conf: 50, confn: 80, st: [[40, 'triggered']], pts: [], row: null };
  quiet.res = W.patResult(S, quiet, 365);
  const E = { rows: [row({ ref: 'alert:1', col: 'pdl_fade', m: 20, side: 'long', setup: 'PDL fade', px: 2000, stop: 1980, tgt: 2040, hit: 'none', x: 365, xp: 2004 })], pats: [quiet] };
  assert.deepEqual(of(S, 100, E).map(t => t.id), ['alert:1', 'p:9']);          // the pattern trigger is newer, the alarm still reads first
  assert.deepEqual(of(S, 370, E).map(t => [t.id, t.state]), [['alert:1', 'flat'], ['p:9', 'flat']]);
});

test('the stylesheet never styles a state class on its own (the script puts those on rows, cells and digits)', async () => {
  const fs = await import('node:fs');
  const css = fs.readFileSync(new URL('../../web/watchlist.html', import.meta.url), 'utf8').split('<style>')[1].split('</style>')[0].replace(/\/\*[\s\S]*?\*\//g, '');
  const states = ['ch', 'ch2', 'flash', 'flash2', 'on', 'open', 'hot', 'live', 'lng', 'sht', 'st-new', 'nov', 'done', 'wait', 'bad', 'playing', 'hl', 'in', 'nw'];
  const bare = [];
  css.split('}').forEach(rule => { const sel = rule.split('{')[0]; if (sel.includes('@')) return;
    sel.split(',').forEach(s => { const m = s.trim().match(/^\.([\w-]+)(?::[\w-]+(\([^)]*\))?)*$/); if (m && states.includes(m[1])) bare.push(s.trim()); }); });
  assert.deepEqual(bare, []);
});

test('the price axis keeps the live price at its level and moves the other tags clear of it, in price order', () => {
  const out = W.axis([{ id: 'c', y: 109 }, { id: 'a', y: 100 }, { id: 'now', y: 104, pin: true, h: 16 }, { id: 'b', y: 108 }], 20, 200);
  assert.deepEqual(out.map(g => [g.id, g.ty]), [['a', 89], ['now', 104], ['b', 119], ['c', 132]]);   // 15 px beside the pill, 13 px between two tags
});

test('the price axis: a crowd at an edge stays inside the pane, and only then moves the live price', () => {
  const top = W.axis([{ id: 'up1', y: -1000 }, { id: 'up2', y: -999 }, { id: 'now', y: 22, pin: true, h: 16 }, { id: 'd', y: 30 }], 20, 200);
  assert.deepEqual(top.map(g => [g.id, g.ty]), [['up1', 20], ['up2', 33], ['now', 48], ['d', 63]]);
  const low = W.axis([{ id: 'x', y: 190 }, { id: 'now', y: 198, pin: true, h: 16 }, { id: 'dn', y: 1200 }], 20, 200);
  assert.deepEqual(low.map(g => [g.id, g.ty]), [['x', 170], ['now', 185], ['dn', 200]]);
});

test('the price axis without a live price: tags far apart stay where they are, tags too close step down', () => {
  assert.deepEqual(W.axis([{ id: 'p', y: 40 }, { id: 'q', y: 90 }, { id: 'r', y: 95 }], 20, 200).map(g => g.ty), [40, 90, 103]);
  assert.deepEqual(W.axis([], 20, 200), []);
});

// ---------- the page on the site: the live edge, the sessions, the search box, the saved list ----------
test('the live edge: a running session ends at the close of its last stored minute, a settled one at the close', () => {
  assert.equal(W.edge({ live: true, last: 76 }), 77);
  assert.equal(W.edge({ live: true, last: null }), 0);
  assert.equal(W.edge({ live: true, last: 374 }), 375);
  assert.equal(W.edge({ live: false, last: 120 }), 375);
  assert.equal(W.edge(null), 375);
});

test('a session date reads as the site labels it, with the year when asked', () => {
  assert.equal(W.dayLabel('2026-12-11'), 'Fri 11 Dec');
  assert.equal(W.dayLabel('2026-12-04', true), 'Fri 4 Dec 2026');
  assert.equal(W.dayLabel('2027-01-01', true), 'Fri 1 Jan 2027');
  assert.equal(W.dayLabel('nonsense'), 'nonsense');
});

test('search: symbols that start with the text, then symbols that hold it, then a sector; eight at most', () => {
  const U = [['TCS', 'IT'], ['TATASTEEL', 'METALS'], ['TATAMOTORS', 'AUTO'], ['M&M', 'AUTO'], ['INFY', 'IT'], ['HINDALCO', 'METALS'], ['BAJAJ-AUTO', 'AUTO'], ['MARUTI', 'AUTO'], ['ABB', 'CAP GOODS']];
  assert.deepEqual(W.search(U, 'ta'), ['TATASTEEL', 'TATAMOTORS']);
  assert.deepEqual(W.search(U, 'm&m'), ['M&M']);
  assert.deepEqual(W.search(U, 'auto'), ['BAJAJ-AUTO', 'TATAMOTORS', 'M&M', 'MARUTI']);     // the symbol that holds it first, then the sector
  assert.deepEqual(W.search(U, 'cap goods'), ['ABB']);
  assert.deepEqual(W.search(U, 'tcs ltd'), ['TCS']);                                         // typed past the symbol
  assert.deepEqual(W.search(U, 'in'), ['INFY', 'HINDALCO']);
  assert.deepEqual(W.search(U, 'it'), []);                                                   // two letters never search a sector
  assert.deepEqual(W.search(U, 'zz'), []);
  assert.deepEqual(W.search(U, '  '), []);
  const many = Array.from({ length: 20 }, (_, i) => ['AB' + i, 'X']);
  assert.equal(W.search(many, 'ab').length, 8);
});

test('the empty search box offers the latest alarms up to the clock, newest first, one line a stock', () => {
  const R = [[5, 'AAA'], [5, 'BBB'], [70, 'CCC'], [120, 'AAA'], [200, 'DDD']];
  assert.deepEqual(W.latest(R, 130, 6), ['AAA', 'CCC', 'BBB']);
  assert.deepEqual(W.latest(R, 4, 6), []);
  assert.deepEqual(W.latest(R, 375, 2), ['DDD', 'AAA']);
  assert.deepEqual(W.latest(null, 375, 6), []);
});

test('the saved list after one change, as the server applies it', () => {
  const L = [{ s: 'TCS', on: true }, { s: 'INFY', on: false }];
  assert.deepEqual(W.listOp(L, { op: 'add', s: 'M&M' }), [{ s: 'M&M', on: true }, { s: 'TCS', on: true }, { s: 'INFY', on: false }]);   // a new stock goes first
  assert.deepEqual(W.listOp(L, { op: 'add', s: 'INFY' }), [{ s: 'TCS', on: true }, { s: 'INFY', on: true }]);                          // a saved one is shown where it is
  assert.deepEqual(W.listOp(L, { op: 'remove', s: 'TCS' }), [{ s: 'INFY', on: false }]);
  assert.deepEqual(W.listOp(L, { op: 'hide', s: 'TCS' }), [{ s: 'TCS', on: false }, { s: 'INFY', on: false }]);
  assert.deepEqual(W.listOp(L, { op: 'show', s: 'INFY' }), [{ s: 'TCS', on: true }, { s: 'INFY', on: true }]);
  assert.deepEqual(W.listOp(L, { op: 'show', s: 'SBIN' }), L);                               // not on the list: nothing to do
  assert.deepEqual(W.listOp(L, { op: 'all', on: false }), [{ s: 'TCS', on: false }, { s: 'INFY', on: false }]);
  assert.deepEqual(W.listOp(L, { op: 'nonsense' }), L);
  assert.deepEqual(L, [{ s: 'TCS', on: true }, { s: 'INFY', on: false }]);                   // the list handed in is left alone
});

test('a full list takes no new stock, and still shows one it holds', () => {
  const full = Array.from({ length: W.LIST_MAX }, (_, i) => ({ s: 'S' + i, on: i > 0 }));
  assert.equal(W.LIST_MAX, 60);
  assert.deepEqual(W.listOp(full, { op: 'add', s: 'NEW' }), full);
  assert.equal(W.listOp(full, { op: 'add', s: 'S0' })[0].on, true);
});

test('the first list: the old Watch tab\'s stocks when this browser kept some, else the starting five with two more saved', () => {
  assert.deepEqual(W.seed('["TCS","INFY"]'), [{ s: 'TCS', on: true }, { s: 'INFY', on: true }]);
  const d = W.seed(null);
  assert.deepEqual(d.filter(x => x.on).map(x => x.s), ['M&M', 'FORCEMOT', 'ASIANPAINT', 'MUTHOOTFIN', 'AMBER']);
  assert.deepEqual(d.filter(x => !x.on).map(x => x.s), ['TCS', 'EICHERMOT']);
  for (const raw of ['not json', '[]', '{"a":1}', '', '[5,null]']) assert.deepEqual(W.seed(raw), d);
  assert.deepEqual(W.seed('["tcs", 5, "TCS", ""]'), [{ s: 'TCS', on: true }]);
  d[0].on = false; assert.equal(W.seed(null)[0].on, true);                                   // every call hands out its own list
});

test('a row\'s signature moves when its levels, size, gate, odds or result arrive or change', () => {
  const r = { ref: 'alert:1', px: 100, stop: 98, tgt: 104, rr: 2, sh: null, risk: null, gate: null, odds: null, past: [], hit: null, x: null, xp: null };
  const a = W.rowSig(r);
  assert.equal(W.rowSig(Object.assign({}, r)), a);
  for (const ch of [{ sh: 10 }, { risk: 300 }, { gate: 'PASS' }, { odds: [48, 29, 'edge'] }, { stop: 97 }, { tgt: 105 }, { hit: 'stop', x: 100, xp: 98 }, { past: ['t'] }, { px: 101 }, { entry: 101 }])   // entry: a ticket's own field
    assert.notEqual(W.rowSig(Object.assign({}, r, ch)), a, JSON.stringify(ch));
  assert.equal(W.rowSig(null), '');
});

test('a pattern reads its score and its record as of the state it is in', () => {
  const p = { by: { forming: { score: 4, conf: 34.4, n: 408, own: false }, triggered: { score: 6, conf: 51.2, n: 133, own: true } } };
  assert.equal(W.patNote(p, 'forming'), 'score 4 · this kind reached T1 on 34 % of 408 past triggers');
  assert.equal(W.patNote(p, 'triggered'), 'score 6 · this kind at this score reached T1 on 51 % of 133 past triggers');
  assert.equal(W.patNote(p, 'failed'), '');
  assert.equal(W.patNote({ by: { forming: { score: 3, conf: null, n: null, own: false } } }, 'forming'), 'score 3');
  assert.equal(W.patNote({}, 'forming'), '');
});

// ---------- review fixes (13 Dec 2026) ----------
const ist = (h, m, s = 0) => Date.UTC(2026, 11, 14, h, m, s) - 330 * 60000;      // a wall-clock time in IST as epoch ms

test('a running session that stopped moving is stale: the last candle is over three minutes behind the clock', () => {
  const d = { live: true, last: 41 };                                             // the 09:56 candle, closed at 09:57
  assert.equal(W.stale(d, ist(9, 57, 30), 0), null);
  assert.equal(W.stale(d, ist(9, 59, 59), 0), null);
  assert.equal(W.stale(d, ist(10, 0, 10), 0), '09:57');
  assert.equal(W.stale(d, ist(13, 0), 0), '09:57');
});

test('two polls failed in a row make a running session stale whatever the clock says', () => {
  const d = { live: true, last: 41 };
  assert.equal(W.stale(d, ist(9, 57, 30), 1), null);
  assert.equal(W.stale(d, ist(9, 57, 30), 2), '09:57');
});

test('a stored session, a session without a candle and the minutes after the close are never stale', () => {
  assert.equal(W.stale({ live: false, last: 374 }, ist(18, 0), 5), null);
  assert.equal(W.stale({ live: true, last: null }, ist(9, 15, 30), 0), null);
  assert.equal(W.stale(null, ist(10, 0), 0), null);
  assert.equal(W.stale({ live: true, last: 374 }, ist(15, 45), 0), null);        // closed: nothing more can come
});

test('on a running session the Inside open cell says deciding until the 09:20 list can have been read', () => {
  const S = stock({ pc: 3000, ph: 3100, pl: 2900, path: [[0, 3000], [374, 3050]] }), sn = W.at(S, 5.2);
  const none = { rows: [], pats: [], why: null }, left = { rows: [], pats: [], why: 'inside, no alarm' };
  for (const E of [none, left]) {
    const c = W.ioCell(S, sn, E, { fire: 5, wait: true });
    assert.equal(c.w, 'deciding…'); assert.equal(c.forming, true); assert.match(c.d, /09:20/);
  }
  assert.equal(W.ioCell(S, sn, left, { fire: 5, wait: false }).w, 'no alarm');
  assert.equal(W.ioCell(S, sn, none, { fire: 5, wait: false }).d, 'under ₹2,000 at 09:20');
  const fired = { rows: [row({ ref: 'alert:1', col: 'io_long', m: 5, side: 'long', setup: 'Inside open long', px: 3001, stop: 2990, tgt: 3100 })], pats: [], why: null };
  assert.match(W.ioCell(S, sn, fired, { fire: 5, wait: true }).w, /^BUY/);        // the alarm itself is shown as soon as it is here
});

test('ioWait: only a running session whose 09:20 candle is not stored yet', () => {
  assert.equal(W.ioWait({ live: true, last: 4, fire: 5 }), true);
  assert.equal(W.ioWait({ live: true, last: 5, fire: 5 }), false);
  assert.equal(W.ioWait({ live: false, last: 4, fire: 5 }), false);
  assert.equal(W.ioWait(null), false);
});

test('the story of an exit without a stored exit price uses the level, as the ticket does', () => {
  const S = stock({ pc: 3000, ph: 3100, pl: 2900, path: [[0, 3000], [374, 3050]] });
  const E = { rows: [row({ ref: 'alert:1', col: 'pdl_fade', m: 20, side: 'long', setup: 'PDL fade', px: 3000, stop: 2970, tgt: 3030, hit: 'target', x: 60, xp: null })], pats: [], why: null };
  const line = W.story(S, E, 365).find(v => /target reached/.test(v.text));
  assert.match(line.text, /target reached at 3,030\.00 \(\+1\.00 %\)/);
});
