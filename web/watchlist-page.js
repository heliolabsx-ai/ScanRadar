/* Watchlist page (web/watchlist.html): the clock, the search box, the saved list, one row per stock with a cell per system,
   the stock card, the canvases and the site's chart in a frame. Pure logic is in watchlist.js (ScanWL).
   Data: GET /api/watchlist?day=&symbols= (api/watchlist.py), asked for the saved stocks and, as they are needed, for the
   stocks the search box shows. A running session is read again every 15 seconds and the clock sits at the close of its
   last stored minute; any stored session replays on the page's own clock. The list is kept on the server
   (GET / POST /api/watchlist/list), so every browser shows the same one; which cards are open is this browser's. */
(function () {
  'use strict';
  const W = window.ScanWL, ST = window.ScanStructure || null, $ = id => document.getElementById(id);
  const { END, hhmm, fmt, sg, mult, esc } = W;
  const BASE = 375 / 150;                                    // market minutes a second at 1×: the day in two and a half minutes
  const POLL = 15000, N_CHIPS = 6, WAITS = 80;                 // a running session is read every 15 s; a session still being prepared, for 20 minutes
  const WORD = { flat: 'cannot resolve by close', coin: 'coin flip', edge: 'odds favour the target', bad: 'odds favour the stop' };
  const MONO = '"JetBrains Mono", ui-monospace, Menlo, monospace';
  const ord = n => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');

  let DAYS = [], ALL = [], DAY = null, D = null, LIST = [], OPEN = new Set(), NODES = {}, EVS = [], SC = {}, QR = [], QH = 0, qTimer = 0;
  let LIMIT = END, following = false, refreshing = false, waits = 0, fails = 0, STALE = null;      // LIMIT: where the clock may go (a running session: its last stored minute)
  let REV = null, QUEUE = [], sending = false, LOCAL = false, listMsg = '', listSeq = 0;   // the saved list: the server's revision, changes not sent yet, server out of reach
  const LOADING = new Set(), FAILED = {};
  let t = 0, playing = false, speed = 1, lastTs = 0, dirty = true, quiet = true, lastT = -1, lastK = -1, lastSlow = 0, lastCv = 0, paintedT = -99, loadSeq = 0;
  let CHARTS = true; try { CHARTS = localStorage.getItem('wl.charts') !== '0'; } catch (e) { }      // the chart and the entry & exit list under every row
  let TF = 5; try { TF = W.tfOf(localStorage.getItem('wl.tf')); } catch (e) { }                    // the candle size of every chart: 5, 15 or 75 minutes
  // Earlier sessions for the 15- and 75-minute candles, per day and size ('2026-12-17|15'): the sessions (oldest first), each
  // stock's slots, the stocks without any (none), those asked for now (asking), and when the last request failed.
  const HIST = {}, WANT = new Set(); let TFE = 0;

  // ---------- data ----------
  const patience = () => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(60000) : undefined;      // a request that never answers must not hold the polling for good
  async function api(path, body) {
    const res = await fetch(path, body === undefined ? { cache: 'no-store', signal: patience() } : { method: 'POST', cache: 'no-store', signal: patience(), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) { let d = ''; try { d = (await res.json()).detail || ''; } catch (e) { } const err = new Error(typeof d === 'string' && d ? d : 'HTTP ' + res.status); err.status = res.status; throw err; }
    return res.json();
  }
  const dayURL = (day, syms) => `/api/watchlist?day=${encodeURIComponent(day)}&symbols=${encodeURIComponent(syms.join(','))}`;
  const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return h; };
  // A session on the page: what is true of the day (dayFacts) and, per stock that was asked for, its bars S, its alarms,
  // patterns and story E, yesterday in 5-minute bars (prev) and its own record (hist). miss = asked, without candles.
  const blank = day => ({ day, label: W.dayLabel(day), live: false, final: false, last: null, pending: false, fire: 5, flat: 365, settings: {}, io: { fire: 5 },
    syms: [], univ: [], sec: {}, cols: {}, recent: [], S: {}, E: {}, prev: {}, hist: {}, miss: new Set() });
  // What an answer says about the session itself. Every answer carries it; only the regular read applies it, so the clock
  // of a running session moves when the saved stocks' own bars have arrived.
  function dayFacts(d, b) {
    d.label = b.label || d.label; d.live = !!b.live; d.final = !!b.final; d.last = b.last; d.pending = !!b.pending;
    d.fire = b.fire; d.flat = b.flat; d.settings = b.settings || {}; d.io = { fire: b.fire, wait: W.ioWait(d) }; d.recent = b.recent || [];
    d.univ = b.universe || []; d.syms = d.univ.map(u => u[0]); d.sec = {}; d.univ.forEach(u => { d.sec[u[0]] = u[1] || ''; });
    d.cols = {}; (b.cols || []).forEach(c => { d.cols[c.key] = c; });
  }
  // The stocks of an answer, each one replaced whole: its bars, its board rows (a live row and its replay copy are one
  // alarm), its patterns graded on its own bars up to flat-by, and its story.
  function dayStocks(d, b) {
    const rows = {}, pats = {};
    W.board(b.rows || []).forEach(r => { (rows[r.s] = rows[r.s] || []).push(W.asTrade(r)); });
    (b.pats || []).forEach(p => { (pats[p.s] = pats[p.s] || []).push(p); });
    (b.stocks || []).forEach(x => {
      const s = x.s, S = W.prep(x), E = { rows: (rows[s] || []).sort((p, q) => p.m - q.m), pats: pats[s] || [], why: (b.why || {})[s] || null };
      E.pats.forEach(p => { p.res = W.patResult(S, p, d.flat); p.row = W.patRow(E.rows, p); });
      E.story = W.story(S, E, d.flat); E.sk = hash(E.story.map(v => v.m + v.text).join('|'));
      d.S[s] = S; d.E[s] = E; d.hist[s] = (b.hist || {})[s] || {}; d.prev[s] = (x.prev || []).map(v => ({ h: v[0], l: v[1], c: v[2] })); d.miss.delete(s);
    });
    (b.missing || []).forEach(s => { d.miss.add(s); delete d.S[s]; delete d.E[s]; delete d.prev[s]; delete d.hist[s]; });
    SC = {};
  }
  // Stocks the page needs and does not hold yet (a search result, a stock just added): asked for once, a failure waits 5 s.
  async function ensure(syms) {
    const d = D; if (!d) return;
    const need = syms.filter(s => !d.S[s] && !d.miss.has(s) && !LOADING.has(s) && d.sec[s] !== undefined && !(FAILED[s] > Date.now() - 5000)).slice(0, W.LIST_MAX);
    if (!need.length) return;
    need.forEach(s => LOADING.add(s));
    try { const b = await api(dayURL(d.day, need)); if (D === d) { dayStocks(d, b); need.forEach(s => { if (!d.S[s]) d.miss.add(s); }); afterData(); } }
    catch (e) { need.forEach(s => { FAILED[s] = Date.now(); }); }
    finally { need.forEach(s => LOADING.delete(s)); }
  }
  // New data are in the session: rows that were waiting are built, the timeline's marks and the search results follow.
  function afterData() { renderChips(); renderRows(); renderEvs(); if ($('qd').classList.contains('on')) renderQD(); dirty = true; }
  // The stocks a regular read asks for: the saved ones, and what the search box is showing.
  const pollSet = () => { const out = LIST.map(x => x.s).slice(0, W.LIST_MAX);
    if ($('qd').classList.contains('on') && document.activeElement === $('q')) QR.forEach(s => { if (!out.includes(s) && out.length < W.LIST_MAX) out.push(s); }); return out; };
  // The session's own chip says what the session's answer says: a running day's alarms and patterns move with it.
  function chipFacts(d, b) {
    const c = DAYS.find(x => x.day === d.day), n = b.counts; if (!c || !n) return;
    if (c.alarms === n.alarms && c.patterns === n.patterns && !!c.live === d.live) return;
    c.alarms = n.alarms; c.patterns = n.patterns; c.live = d.live; renderDays();
  }
  function structOf(S, k) {
    if (!ST) return null;
    const j = Math.floor(Math.min(k, END) / 5), c = SC[S.s]; if (c && c.j === j) return c.r;
    const bars = (D.prev[S.s] || []).slice();
    for (let i = 0; i < j; i++) { let h = -Infinity, l = Infinity; for (let m = i * 5; m < i * 5 + 5; m++) { h = Math.max(h, S.h[m]); l = Math.min(l, S.l[m]); } bars.push({ h, l, c: S.c[i * 5 + 4] }); }
    const r = ST.structure(bars, 3); SC[S.s] = { j, r }; return r;
  }

  // ---------- candle sizes ----------
  // What the chart of `s` has of earlier sessions at the size on show. null: the 5-minute chart, the day alone. Else a
  // state: ok (its slots), none (nothing stored before the day), wait (asked for with the next loadHist) or fail (the
  // last request failed: the day is shown alone until one succeeds).
  function histOf(s) {
    if (TF === 5 || !D) return null;
    const h = HIST[D.day + '|' + TF];
    if (h && h.bars[s]) return { state: 'ok', sessions: h.sessions, slots: h.bars[s], h };
    if (h && h.none.has(s)) return { state: 'none' };
    WANT.add(s);
    return { state: h && h.bad.has(s) ? 'fail' : 'wait', sessions: h && h.sessions };      // 'fail' only for a stock a failed request asked for
  }
  // The candles of the newest `ns` earlier sessions of a stock, built once per width of chart.
  function histList(H, s, ns) {
    const c = H.h.cache[s]; if (c && c.ns === ns) return c;
    const hb = W.histBars(H.slots, H.h.tf, ns), n = END / H.h.tf; hb.ns = ns; hb.map = {}; hb.bars.forEach(b => { hb.map[b.s * n + b.j] = b; });
    return (H.h.cache[s] = hb);
  }
  // One request for every chart that drew without its earlier sessions. A failure waits (5 s, then longer, a minute at most);
  // a request the server refuses is not sent again.
  async function loadHist() {
    const d = D; if (!d || TF === 5) { WANT.clear(); return; }
    const key = d.day + '|' + TF, h = HIST[key] || (HIST[key] = { tf: TF, sessions: null, bars: {}, cache: {}, none: new Set(), asking: new Set(), bad: new Set(), fails: 0, failed: 0 });
    if (h.fails && Date.now() - h.failed < Math.min(60000, 5000 * Math.pow(2, h.fails - 1))) return;
    const need = [...WANT].filter(s => d.S[s] && !h.bars[s] && !h.none.has(s) && !h.asking.has(s)).slice(0, W.LIST_MAX); WANT.clear();
    if (!need.length) return;
    need.forEach(s => h.asking.add(s));
    try {
      const b = await api(`/api/watchlist/bars?day=${encodeURIComponent(d.day)}&tf=${h.tf}&symbols=${encodeURIComponent(need.join(','))}`), ses = b.sessions || [];
      if (h.sessions && h.sessions.join() !== ses.join()) { h.bars = {}; h.cache = {}; h.none = new Set(); }      // the stored sessions moved: every stock is read again on the new ones
      h.sessions = ses; Object.keys(b.bars || {}).forEach(s => { h.bars[s] = b.bars[s]; delete h.cache[s]; });
      need.forEach(s => { if (!h.bars[s]) h.none.add(s); }); h.fails = 0; h.bad.clear();
    } catch (e) { if (e.status === 400) need.forEach(s => h.none.add(s)); else { h.fails++; h.failed = Date.now(); need.forEach(s => h.bad.add(s)); } }
    finally { need.forEach(s => h.asking.delete(s)); dirty = true; quiet = true; }
  }
  const tfTitle = v => v === 5 ? '5-minute candles: the day' : `${v}-minute candles: the day and up to ${W.TF_DAYS[v]} sessions before it`;
  const chartLabel = s => `${s}: ${TF}-minute chart with every entry and exit`;
  function setTF(v) {
    v = W.tfOf(v); if (v === TF) return;
    TF = v; try { localStorage.setItem('wl.tf', String(v)); } catch (e) { }
    WANT.clear();
    document.querySelectorAll('.tfs button').forEach(b => { const on = +b.dataset.tf === v; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    Object.keys(NODES).forEach(s => { if (NODES[s].ch) NODES[s].ch.setAttribute('aria-label', chartLabel(s)); });
    const box = $('rows'); box.classList.add('sw'); requestAnimationFrame(() => requestAnimationFrame(() => box.classList.remove('sw')));      // the new candles fade in
    dirty = true; quiet = true;
  }

  // ---------- the saved list: the server's, shown at once on a change and sent in order ----------
  const stored = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } };
  const okList = v => Array.isArray(v) && v.every(x => x && typeof x.s === 'string') ? v.map(x => ({ s: x.s, on: !!x.on })) : null;
  const sameList = (a, b) => a.length === b.length && a.every((x, i) => x.s === b[i].s && x.on === b[i].on);
  function save() { store('wl.list', LIST); store('wl.open', [...OPEN]); }          // wl.list: the copy this browser falls back on when the server is out of reach
  const shown = () => LIST.filter(x => x.on);
  function listChanged() { save(); renderChips(); renderRows(); renderEvs(); dirty = true; quiet = true; }
  function syncNote() {
    const n = QUEUE.length, text = listMsg || (!LOCAL ? '' : n ? `${n} ${n === 1 ? 'change is' : 'changes are'} not saved on the server yet.` : 'The server did not return your list: this is the copy kept in this browser.');
    $('sync').hidden = !text; $('syncText').textContent = text; $('syncRetry').hidden = !LOCAL;
  }
  // The server's list; one that was never saved starts as `first`.
  async function readList(first) {
    let r = await api('/api/watchlist/list');
    if (!r.set) r = await api('/api/watchlist/list', { op: 'seed', items: first });
    return r;
  }
  // The server's list takes the place of the page's: another browser changed it, or the server refused a change.
  function adopt(r) {
    REV = r.rev; const items = okList(r.items) || [];
    if (sameList(items, LIST)) { save(); return; }
    LIST = items; [...OPEN].forEach(s => { if (!LIST.some(x => x.s === s)) OPEN.delete(s); }); listChanged();
  }
  async function flush() {
    if (sending) return; sending = true; let last = null, refused = false;
    try {
      // A list this page has never read may never have been saved: it is seeded (with what the page shows) before the
      // first change reaches it, else the server would take that one change for the whole list.
      if (REV == null) REV = (await readList(LIST)).rev;
      while (QUEUE.length) {
        try { last = await api('/api/watchlist/list', QUEUE[0]); }
        catch (e) { if (e.status !== 400) throw e; refused = true; const m = e.message.replace(/^\w+: /, ''); listMsg = m.charAt(0).toUpperCase() + m.slice(1) + '.'; }      // refused: the server's list stands
        QUEUE.shift(); store('wl.queue', QUEUE);
      }
      if (refused || !last) last = await readList(LIST);
      LOCAL = false; if (!QUEUE.length) adopt(last);
    } catch (e) { LOCAL = true; }
    finally { sending = false; syncNote(); if (QUEUE.length && !LOCAL) flush(); }
  }
  // The list as another browser left it: asked when an answer carries another revision, and when the page is looked at again.
  async function reloadList() {
    if (sending) return; if (QUEUE.length) { flush(); return; }
    const seq = listSeq;                                                             // a change made while this read is on its way is newer than its answer
    try { const r = await readList(LIST); LOCAL = false; if (seq === listSeq && !sending && !QUEUE.length) adopt(r); } catch (e) { LOCAL = true; }
    syncNote();
  }
  const noteRev = rev => { if (rev != null && REV != null && rev !== REV && !sending && !QUEUE.length) reloadList(); };
  // One change by the viewer: on the page at once, then to the server.
  function change(op) {
    const next = W.listOp(LIST, op);
    if (sameList(next, LIST)) { if (op.op === 'add' && LIST.length >= W.LIST_MAX && !LIST.some(x => x.s === op.s)) { listMsg = `The list is full (${W.LIST_MAX} stocks); remove one first.`; syncNote(); } return; }
    listMsg = ''; listSeq++; LIST = next; if (op.op === 'remove') OPEN.delete(op.s);
    QUEUE.push(op); store('wl.queue', QUEUE); listChanged(); syncNote(); flush();
  }
  function addStock(s) {
    change({ op: 'add', s });
    const n = NODES[s]; if (n) { n.st.classList.remove('st-new'); void n.st.offsetWidth; n.st.classList.add('st-new'); const r = n.st.getBoundingClientRect(); if (r.top < 0 || r.bottom > window.innerHeight) n.st.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  }
  function removeStock(s) { change({ op: 'remove', s }); }
  function toggleStock(s) { const it = LIST.find(x => x.s === s); if (it) change({ op: it.on ? 'hide' : 'show', s }); }
  async function loadList() {
    const q = stored('wl.queue'); QUEUE = Array.isArray(q) ? q.filter(o => o && typeof o.op === 'string') : [];
    let old = null; try { old = localStorage.getItem('watch'); } catch (e) { }           // the old Watch tab's stocks, for a list that was never saved
    try { const r = await readList(W.seed(old)); REV = r.rev; LIST = okList(r.items) || []; LOCAL = false; }
    catch (e) { LOCAL = true; LIST = okList(stored('wl.list')) || W.seed(old); }
    QUEUE.forEach(op => { LIST = W.listOp(LIST, op); });                                 // changes a dropped connection kept back: shown, then sent again
    const o = stored('wl.open'); OPEN = Array.isArray(o) ? new Set(o.filter(x => typeof x === 'string' && LIST.some(i => i.s === x))) : new Set(LIST.length ? [LIST[0].s] : []);
    save(); syncNote(); if (QUEUE.length && !LOCAL) flush();
  }

  // ---------- small DOM helpers ----------
  // A zone keeps its markup while its shape is the same and only moves the bound values; a new shape rebuilds it and rings.
  function zone(el, shape, html, vals) {
    if (el._s !== shape) {
      const first = el._s === undefined; el._s = shape; el.innerHTML = html(); el._b = {}; el._v = {};
      el.querySelectorAll('[data-b]').forEach(e => e.dataset.b.split(' ').forEach(key => { (el._b[key] = el._b[key] || []).push(e); }));
      if (!first && !quiet && el.classList.contains('sys')) { const a = el.classList.contains('flash'); el.classList.toggle('flash', !a); el.classList.toggle('flash2', a); }
    }
    for (const key in vals) {
      const v = vals[key]; if (el._v[key] === v) continue; el._v[key] = v; const es = el._b[key]; if (!es) continue;
      const p = key.charAt(1) === ':' ? key.charAt(0) : '';
      for (const e of es) { if (p === 'L') e.style.left = v; else if (p === 'W') e.style.width = v; else if (p === 'H') e.style.height = v; else if (p === 'C') e.className = v; else e.textContent = v; }
    }
  }
  function setText(el, v) { if (el._t !== v) { el._t = v; el.textContent = v; } }
  function setClass(el, v) { if (el._c !== v) { el._c = v; el.className = v; } }
  function odo(el, v) {
    const s = fmt(v), old = el._s || ''; if (old === s) return; el._s = s;
    if (old.length !== s.length || el.children.length !== s.length) { el.innerHTML = s.split('').map(ch => `<span class="od">${ch}</span>`).join(''); return; }
    for (let i = 0; i < s.length; i++) if (s[i] !== old[i]) { const sp = el.children[i]; sp.textContent = s[i]; if (!quiet) { const a = sp.classList.contains('ch'); sp.classList.toggle('ch', !a); sp.classList.toggle('ch2', a); } }
  }
  const pill = (cls, text) => `<span class="pill ${cls || ''}">${esc(text)}</span>`;
  const dots = past => past && past.length ? `<span class="dots" title="the same plan on its last ${past.length} sessions">${past.map(p => `<i class="${p === 't' ? 't' : p === 's' ? 's' : ''}"></i>`).join('')}</span>` : '';

  // ---------- the clock ----------
  function setPlaying(p) { playing = p; $('rp').classList.toggle('playing', p || following); $('pico').innerHTML = p ? '<path d="M6 4.5h4v15H6zM14 4.5h4v15h-4z" fill="currentColor"/>' : '<path d="M7 4.5v15l13-7.5z" fill="currentColor"/>'; }
  function setT(v) { t = Math.max(0, Math.min(LIMIT, v)); $('at').value = t; }
  // Following a running session: the clock sits at its last stored minute and moves with it. Dragging back leaves it.
  function setFollowing(f) {
    following = !!(f && D && D.live);
    const was = STALE, m = $('mode'); STALE = following ? W.stale(D, Date.now(), fails) : null;      // Live is not claimed on data that stopped arriving
    m.textContent = STALE ? 'Stale' : following ? 'Live' : 'Replay'; m.className = 'mode' + (STALE ? ' stale' : following ? ' live' : '');
    m.title = STALE ? `No new candle since ${STALE}: the feed, the server or this connection has stopped. The page keeps asking.` : '';
    if (STALE !== was && D) header();
    $('goLive').hidden = following || !(DAYS.some(d => d.live) || (D && D.live));
    $('rp').classList.toggle('playing', playing || following);
  }
  // Looked at every few seconds and after every read: has a running session stopped moving, or started again?
  function freshness() { if (following && D && W.stale(D, Date.now(), fails) !== STALE) setFollowing(true); }
  const phase = k => { const fire = D ? D.fire : 5, flat = D ? D.flat : 365;
    return k < fire ? 'first five minutes' : k < fire + 1 ? 'Inside open decided' : k < 105 ? 'PDL window open to 11:00' : k < 285 ? 'mid-session' : k < flat ? 'no new pattern after 14:00' : k < END ? `flat-by ${hhmm(flat)} passed` : 'session closed'; };
  function frame(ts) {
    if (playing) { const dt = Math.min(0.1, (ts - lastTs) / 1000 || 0); setT(t + dt * BASE * speed); if (t >= LIMIT) { setPlaying(false); if (D && D.live) setFollowing(true); } }
    lastTs = ts;
    if (t !== lastT || dirty) paint(ts);
    if (HOV.size) hoverPaint();
    requestAnimationFrame(frame);
  }
  function paint(ts) {
    const k = Math.min(END, Math.floor(t)), pc = (t / END * 100) + '%';
    $('fill').style.width = pc; $('knob').style.left = pc;
    if (k !== lastK) { $('clock').textContent = hhmm(k); $('phase').textContent = phase(k); EVS.forEach(e => e.el.classList.toggle('on', e.m <= k)); if ($('qd').classList.contains('on')) renderQD(); }
    lastK = k; lastT = t;
    if (playing && !dirty && ts - lastSlow < 110) return;
    if (Math.abs(t - paintedT) > 2.5) quiet = true;
    lastSlow = ts; paintedT = t; const wasDirty = dirty; dirty = false;
    slow(k, ts, wasDirty); quiet = false;
  }
  // The mouse moved over a chart: that chart alone is drawn again (HOV = the stocks concerned), never every row.
  const HOV = new Set();
  function hoverPaint() {
    const C = D ? colors() : null;
    for (const s of HOV) { const n = NODES[s], S = D && D.S[s]; if (!n || !n.ch || !S || !(CHARTS || OPEN.has(s))) continue;
      const sn = W.at(S, t), E = D.E[s]; drawChart(n.ch, S, sn, E, W.tickets(S, sn, E, D.io), n.cur, n.hover, C); }
    HOV.clear(); if (WANT.size) loadHist();
  }
  function slow(k, ts, force) {
    if (!D) return;
    const doCv = force || quiet || !playing || ts - lastCv > 230; if (doCv) { lastCv = ts; HOV.clear(); }
    const C = doCv ? colors() : null;
    for (const it of LIST) {
      const S = D.S[it.s], chip = CHIPS[it.s]; if (!S) continue;
      const sn = W.at(S, t), c = W.cells(S, sn, D.E[it.s], D.io), mood = moodOf(c);
      if (chip) { setText(chip.pc, sg(sn.pct)); setClass(chip.pc, 'pc ' + (sn.pct >= 0 ? 'bull' : 'bear')); chip.el.classList.toggle('hot', !!mood); }
      if (!it.on) continue; const n = NODES[it.s]; if (!n || !n.cells) continue;
      paintRow(n, S, sn, c, mood, doCv, C);
      if (CHARTS || OPEN.has(it.s)) { const E = D.E[it.s], tks = W.tickets(S, sn, E, D.io); zEE(n, S, sn, tks, k); if (doCv) drawChart(n.ch, S, sn, E, tks, n.cur, n.hover, C); }
      if (OPEN.has(it.s) && n.card) paintCard(n, S, sn, c, k, doCv, C);
    }
    if (WANT.size) loadHist();
  }
  // What a stock is doing now, for the row's edge and the chip's dot: an open trade (its side) or something forming.
  function moodOf(c) {
    for (const key of ['io', 'pdhf', 'pdlf']) if (c[key].open) return c[key].row.long ? 'bull' : 'bear';
    if (c.pat.open) return c.pat.p.side === 'long' ? 'bull' : 'bear';
    if (c.pdhf.watch || c.pdlf.watch || c.pat.forming || c.io.forming) return 'am';
    return '';
  }

  // ---------- day chips, timeline ----------
  // The last sessions as chips (a running one says so), every older stored session in a list.
  function renderDays() {
    const older = ALL.filter(x => !DAYS.some(d => d.day === x)), on = !!DAY && !DAYS.some(d => d.day === DAY);
    $('days').innerHTML = DAYS.map(d => `<button class="dchip${d.day === DAY ? ' on' : ''}" data-day="${esc(d.day)}"><b>${esc(d.label)}</b><span${d.live ? ' class="lt"' : ''}>${d.live ? 'live · ' : ''}${d.alarms == null ? '…' : `${d.alarms} alarms · ${d.patterns} patterns`}</span></button>`).join('')
      + (older.length || on ? `<select class="dsel${on ? ' on' : ''}" id="older" aria-label="An older session"><option value="">Older sessions…</option>${(on && !older.includes(DAY) ? [DAY] : []).concat(older).map(x => `<option value="${esc(x)}"${x === DAY ? ' selected' : ''}>${esc(W.dayLabel(x, true))}</option>`).join('')}</select>` : '');
  }
  // The chips with their counts: asked after the session itself, so a cold server never holds the page back.
  async function loadDays() {
    const r = await api('/api/watchlist/days'); DAYS = r.days || []; if (r.all && r.all.length) ALL = r.all;
    renderDays(); if (D) setFollowing(following);
  }
  function renderEvs() {
    const box = $('evs'); EVS = []; if (!D) { box.innerHTML = ''; return; }
    const add = (m, cls, title) => EVS.push({ m, cls, title });
    shown().forEach(it => {
      const E = D.E[it.s], S = D.S[it.s]; if (!S) return;
      E.rows.forEach(r => { if (r.col === 'pat') return; const note = r.col === 'pdh_brk' || r.col === 'pdl_brk'; add(r.m, note ? '' : r.long ? 'el' : 'es', `${it.s} · ${r.setup} ${hhmm(r.m)}`); });
      E.pats.forEach(p => { if (p.t != null) add(p.t, p.side === 'long' ? 'el' : 'es', `${it.s} · ${W.KIND[p.kind] || p.kind} ${hhmm(p.t)}`); });
      ['u1', 'u2', 'd1', 'd2'].forEach(key => { if (S.ev[key] >= 0) add(S.ev[key] + 1, 'eu', `${it.s} · usual move ${hhmm(S.ev[key] + 1)}`); });
    });
    box.innerHTML = EVS.map(e => `<i class="ev ${e.cls}" style="left:${(e.m / END * 100).toFixed(2)}%" title="${esc(e.title)}"></i>`).join('');
    EVS.forEach((e, i) => { e.el = box.children[i]; }); lastK = -1;
  }

  // ---------- search ----------
  // Typed: the day's F&O stocks by symbol or sector. Nothing typed: the stocks of the latest alarms on the board.
  const results = q => !D ? [] : W.norm(q) ? W.search(D.univ, q) : W.latest(D.recent, Math.floor(t), 6).filter(s => D.sec[s] !== undefined);
  function tagsFor(s, sn) {
    const c = W.cells(D.S[s], sn, D.E[s], D.io), out = [];
    if (c.io.fired) out.push([c.io.cls, 'Inside open' + (c.io.star ? ' ★' : '') + ' · ' + c.io.d]);
    if (c.pdhf.fired) out.push([c.pdhf.cls, 'PDH fade · ' + c.pdhf.d]); else if (c.pdhf.watch) out.push(['am', 'PDH fade watching']);
    if (c.pdlf.fired) out.push([c.pdlf.cls, 'PDL fade · ' + c.pdlf.d]); else if (c.pdlf.watch) out.push(['am', 'PDL fade watching']);
    if (c.pdh.beyond) out.push(['bull', 'above PDH']); if (c.pdl.beyond) out.push(['bear', 'below PDL']);
    if (c.pat.forming) out.push(['am', c.pat.w + ' forming']); else if (c.pat.open) out.push([c.pat.cls, c.pat.w + ' triggered']);
    if (sn.ru >= 2) out.push(['am', mult(sn.ru) + ' usual rise']); if (sn.rd >= 2) out.push(['am', mult(sn.rd) + ' usual fall']);
    return out.slice(0, 4);
  }
  function renderQD() {
    const inp = $('q'), box = $('qd'); if (!D || document.activeElement !== inp) { box.classList.remove('on'); return; }
    const q = inp.value.trim(), k = Math.floor(t); QR = results(q); QH = Math.max(0, Math.min(QH, QR.length - 1));
    let html = '';
    if (!q) html += `<div class="qe">${QR.length ? `Latest alarms at ${hhmm(k)} · type to search all ${D.syms.length} F&amp;O stocks` : `Type an NSE symbol or a sector · ${D.syms.length} F&amp;O stocks`}</div>`;
    else if (!QR.length) html += `<div class="qe">No F&amp;O stock matches “${esc(q)}”. Search by NSE symbol (FORCEMOT, M&amp;M) or by sector.</div>`;
    html += QR.map((s, i) => {
      const S = D.S[s], sn = S ? W.at(S, t) : null, saved = LIST.some(x => x.s === s), tags = S ? tagsFor(s, sn) : [];
      return `<div class="qi${i === QH ? ' hl' : ''}" role="option" data-s="${esc(s)}"><div class="n"><b>${esc(s)}</b><span>${esc(D.sec[s] || '')}</span></div>`
        + (S ? `<div class="p">${fmt(sn.px)}<i class="${sn.pct >= 0 ? 'bull' : 'bear'}">${sg(sn.pct)}</i></div>` : `<div class="p mut">${D.miss.has(s) ? 'no candles' : '…'}</div>`)
        + `<span class="a${saved ? ' in' : ''}">${saved ? 'saved ✓' : '+ add'}</span>`
        + (tags.length ? `<div class="bd">${tags.map(x => `<span class="tag ${x[0] === 'mut' ? '' : x[0]}">${esc(x[1])}</span>`).join('')}</div>` : '') + '</div>';
    }).join('');
    box.innerHTML = html; box.classList.add('on');
    const need = QR.filter(s => !D.S[s] && !D.miss.has(s));                               // their price and tags come with their data
    clearTimeout(qTimer); if (need.length) qTimer = setTimeout(() => ensure(need), 140);
  }
  function pick(s) { if (!s) return; addStock(s); const inp = $('q'); inp.value = ''; inp.blur(); $('qd').classList.remove('on'); }

  // ---------- the saved chips ----------
  let CHIPS = {};
  function renderChips() {
    const box = $('chips'), old = CHIPS; CHIPS = {};
    LIST.forEach((it, i) => {
      let c = old[it.s];
      if (!c) { const el = document.createElement('button'); el.className = 'wc'; el.dataset.s = it.s; el.title = 'Show or hide ' + it.s;
        el.innerHTML = `<i class="dotf"></i><b>${esc(it.s)}</b><span class="pc"></span><span class="rm" data-rm="1" title="Remove ${esc(it.s)} from the list" aria-label="Remove ${esc(it.s)}">×</span>`;
        c = { el, pc: el.querySelector('.pc') }; }
      c.el.classList.toggle('on', it.on); c.el.setAttribute('aria-pressed', it.on ? 'true' : 'false');
      if (D && !D.S[it.s]) { c.pc.textContent = rowState(it.s) === 'wait' ? '…' : 'no data'; c.pc.className = 'pc mut'; c.pc._t = c.pc._c = null; }
      if (box.children[i] !== c.el) box.insertBefore(c.el, box.children[i] || null);
      CHIPS[it.s] = c;
    });
    Object.keys(old).forEach(s => { if (!CHIPS[s]) old[s].el.remove(); });
    const n = shown().length; $('fc').textContent = LIST.length ? `${n} shown · ${LIST.length} saved` : '';
  }

  // ---------- rows ----------
  // ok: the stock's data are on the page · wait: asked for, not here yet · miss: no candles on this session
  const rowState = s => !D ? 'wait' : D.S[s] ? 'ok' : D.miss.has(s) || (D.syms.length && D.sec[s] === undefined) ? 'miss' : 'wait';
  function makeRow(s) {
    const st = document.createElement('div'); st.className = 'st' + (CHARTS ? '' : ' nov'); st.dataset.s = s;
    const S = D.S[s], state = rowState(s);
    if (!S) { st.innerHTML = state === 'wait' ? `<div class="empty">Loading <b>${esc(s)}</b>…</div>` : `<div class="empty"><b>${esc(s)}</b> has no candles on this session${D.live ? ' yet' : ''}.</div>`; return { st, state }; }
    st.innerHTML = `<div class="gr" role="button" tabindex="0" aria-expanded="false"><div class="c0"><div class="sy"><b>${esc(s)}</b><span>${esc(S.sec || '')}</span><i>▾</i></div><div class="px mono"></div><canvas class="spk"></canvas><div class="pc mono"></div></div>`
      + W.COLS.map(c => c[0] === 'um' ? `<div class="cl" data-c="um"><span class="lb">${c[1]}</span><span class="ur"><span class="w"></span><span class="g2 u"><i></i></span></span><span class="ur"><span class="w w2"></span><span class="g2 dn"><i></i></span></span><span class="d"></span></div>`
        : `<div class="cl" data-c="${c[0]}"><span class="lb">${c[1]}</span><span class="w"></span><span class="d"></span></div>`).join('') + '</div>'
      + `<div class="vis"><div class="cw" data-chart="1" title="Open the site's full chart of ${esc(s)}"><canvas class="cvs" aria-label="${esc(chartLabel(s))}"></canvas><span class="cx" aria-hidden="true">⤢</span>`
      + `<div class="tfs" role="group" aria-label="Candle size">${W.TFS.map(v => `<button type="button" data-tf="${v}"${v === TF ? ' class="on"' : ''} aria-pressed="${v === TF}" title="${tfTitle(v)}">${v}m</button>`).join('')}</div></div><div class="ee"></div></div>`
      + '<div class="cbx"></div>';
    const n = { st, state, gr: st.firstChild, cbx: st.lastChild, px: st.querySelector('.px'), pc: st.querySelector('.c0 .pc'), spk: st.querySelector('.spk'), cells: {}, card: null,
      ch: st.querySelector('.cvs'), ee: st.querySelector('.ee'), sel: null, cur: null, more: false, hover: null, tkey: null };
    const cw = st.querySelector('.cw');                                       // a mouse over the chart reads the bar under it
    cw.addEventListener('pointermove', e => { if (e.pointerType !== 'mouse') return; const r = cw.getBoundingClientRect(); n.hover = { x: e.clientX - r.left, y: e.clientY - r.top }; HOV.add(s); });
    cw.addEventListener('pointerleave', () => { if (n.hover) { n.hover = null; HOV.add(s); } });
    st.querySelectorAll('.cl').forEach(el => { n.cells[el.dataset.c] = { el, w: el.querySelector('.w'), w2: el.querySelector('.w2'), d: el.querySelector('.d'), g: el.querySelectorAll('.g2 i') }; });
    return n;
  }
  function renderRows() {
    const box = $('rows'), want = shown().map(x => x.s);
    box.querySelectorAll(':scope > .empty').forEach(e => e.remove());
    if (!D) { Object.keys(NODES).forEach(s => { NODES[s].st.remove(); }); NODES = {}; box.innerHTML = '<div class="empty">Loading the session…</div>'; return; }
    Object.keys(NODES).forEach(s => { if (!want.includes(s) || NODES[s].state !== rowState(s)) { NODES[s].st.remove(); delete NODES[s]; } });      // a row whose data came or went is built again
    want.forEach((s, i) => { let n = NODES[s]; if (!n) n = NODES[s] = makeRow(s); if (box.children[i] !== n.st) box.insertBefore(n.st, box.children[i] || null); setOpen(s, OPEN.has(s), true); });
    const wait = LIST.map(x => x.s).filter(s => rowState(s) === 'wait'); if (wait.length) ensure(wait);
    if (!want.length) box.innerHTML = `<div class="empty">${LIST.length ? 'Every saved stock is hidden. Tap one above to show it.' : '<b>Your list is empty.</b> Search a stock above and add it.'}</div>`;
    $('openAll').textContent = want.length && want.every(s => OPEN.has(s)) ? 'close all cards' : 'open all cards';
  }
  function setOpen(s, on, silent) {
    const n = NODES[s]; if (on) OPEN.add(s); else OPEN.delete(s);
    if (n && n.gr) { n.st.classList.toggle('open', on); n.gr.setAttribute('aria-expanded', on ? 'true' : 'false'); if (on && !n.card) buildCard(n, s); }
    if (!silent) { save(); dirty = true; quiet = true; const want = shown().map(x => x.s); $('openAll').textContent = want.length && want.every(x => OPEN.has(x)) ? 'close all cards' : 'open all cards'; }
  }
  function paintRow(n, S, sn, c, mood, doCv, C) {
    odo(n.px, sn.px); setText(n.pc, sg(sn.pct)); setClass(n.pc, 'pc mono ' + (sn.pct >= 0 ? 'bull' : 'bear'));
    setClass(n.st, 'st' + (mood ? ' a' + mood : '') + (OPEN.has(S.s) ? ' open' : '') + (!CHARTS && !OPEN.has(S.s) ? ' nov' : '') + (n.st.classList.contains('st-new') ? ' st-new' : ''));
    for (const col of W.COLS) {
      const key = col[0], v = c[key], cell = n.cells[key], sk = v.cls + '|' + v.w + '|' + (v.tr ? v.tr.state : '');
      setText(cell.w, v.w); setClass(cell.w, 'w ' + (key === 'um' ? v.cu : v.cls)); setText(cell.d, v.d); if (cell.w2) { setText(cell.w2, v.w2); setClass(cell.w2, 'w w2 ' + v.cd); }
      if (cell.k !== sk) { const first = cell.k === undefined; cell.k = sk; if (!first && !quiet) { const a = cell.el.classList.contains('flash'); cell.el.classList.toggle('flash', !a); cell.el.classList.toggle('flash2', a); } }
      cell.el.classList.toggle('live', !!v.open);
      if (key === 'um' && cell.g.length === 2) { const a = v.none ? '0%' : Math.min(100, v.ru / 2.5 * 100).toFixed(1) + '%', b = v.none ? '0%' : Math.min(100, v.rd / 2.5 * 100).toFixed(1) + '%';
        if (cell.ga !== a) { cell.ga = a; cell.g[0].style.width = a; } if (cell.gb !== b) { cell.gb = b; cell.g[1].style.width = b; } }
    }
    if (doCv) drawSpark(n.spk, S, sn, C);
  }

  // ---------- the stock card ----------
  function buildCard(n, s) {
    n.cbx.innerHTML = `<div class="card"><div class="chd"><div class="big mono"></div><div class="chm"><div class="chp mono"></div><div class="chw"></div></div><span class="grow"></span>`
      + `<button class="obtn" data-chart="1">Open chart ⤢</button><button class="xbtn" data-close="1" aria-label="Close the card">✕</button></div>`
      + `<canvas class="pos" aria-label="Where the price is between yesterday's levels"></canvas><div class="tiles" data-z="tiles"></div>`
      + `<div class="k s2">The systems on this stock, now</div><div class="sysg">${['pdh', 'pdl', 'pdhf', 'pdlf', 'io', 'pat', 'oth'].map(z => `<div class="sys" data-z="${z}"></div>`).join('')}</div>`
      + `<div class="k s2">Usual move · how far it normally travels inside one day</div><div class="two um2"><div class="box" data-z="um"></div><div class="box" data-z="lad"></div></div>`
      + `<div class="k s2">Today · the story so far</div><div class="box sto" data-z="story"></div></div>`;
    const z = {}; n.cbx.querySelectorAll('[data-z]').forEach(e => { z[e.dataset.z] = e; });
    n.card = { big: n.cbx.querySelector('.big'), chp: n.cbx.querySelector('.chp'), chw: n.cbx.querySelector('.chw'), pos: n.cbx.querySelector('.pos'), z };
  }
  function paintCard(n, S, sn, c, k, doCv, C) {
    const cd = n.card, E = D.E[S.s], ch = sn.px - S.pc;
    odo(cd.big, sn.px); setText(cd.chp, `${sg(sn.pct)} · ${ch >= 0 ? '+' : '−'}${fmt(Math.abs(ch))}`); setClass(cd.chp, 'chp mono ' + (sn.pct >= 0 ? 'bull' : 'bear')); setText(cd.chw, W.words(S, sn).join(' · '));
    zTiles(cd.z.tiles, S, sn, k); zLine(cd.z.pdh, S, sn, c.pdh, true, k); zLine(cd.z.pdl, S, sn, c.pdl, false, k);
    zFade(cd.z.pdhf, S, sn, c.pdhf, true, k); zFade(cd.z.pdlf, S, sn, c.pdlf, false, k); zIO(cd.z.io, S, sn, c.io, k); zPat(cd.z.pat, S, sn, c.pat, k, E); zOth(cd.z.oth, S, sn, k, E);
    zUsual(cd.z.um, S, sn, k); zLadder(cd.z.lad, S, sn); zStory(cd.z.story, S, k, E);
    if (doCv) drawPos(cd.pos, S, sn, C);
  }

  // One trade inside a block: the stop-to-target track, the result so far, the levels, the size and the replay odds.
  function tradeHTML(r, tr, id, k, tl) {
    tl = tl || 'target';
    return `<div class="tk ${tr.state}"><i class="en" style="left:${(tr.pe * 100).toFixed(1)}%"></i><i class="fl" data-b="L:${id}fl W:${id}fw C:${id}fc"></i><i class="dt" data-b="L:${id}dt"></i></div>`
      + `<div class="tke"><span>stop ${fmt(r.stop)}</span><span>${tl} ${fmt(r.tgt)}</span><span class="rs" data-b="C:${id}rc ${id}res"></span></div>`
      + `<div class="sl">${r.long ? 'BUY' : 'SELL'} <b>${fmt(r.entry)}</b> at ${hhmm(r.m)}${r.rr != null ? ` · R:R 1:${(+r.rr).toFixed(2)}` : ''}${r.sh ? ` · <span class="nb">${r.sh} sh · ₹${fmt(r.risk, 0)} at risk${r.gate ? ` · <em class="${r.gate === 'PASS' ? 'bull' : 'bear'}">${esc(r.gate)}</em>` : ''}</span>` : r.gate ? ` · <em class="${r.gate === 'PASS' ? 'bull' : 'bear'}">${esc(r.gate)}</em>` : ''}</div>`
      + (r.odds && k > r.m ? `<div class="sl sx">Replays of its past sessions: ${tl} first <b>${(+r.odds[0]).toFixed(0)} %</b>, stop first <b>${(+r.odds[1]).toFixed(0)} %</b> · ${WORD[r.odds[2]] || ''}${dots(r.past)}</div>` : '');
  }
  function tradeVals(v, tr, id) {
    v['L:' + id + 'fl'] = (Math.min(tr.p, tr.pe) * 100).toFixed(1) + '%'; v['W:' + id + 'fw'] = (Math.abs(tr.p - tr.pe) * 100).toFixed(1) + '%'; v['C:' + id + 'fc'] = 'fl' + (tr.g < 0 ? ' bad' : '');
    v['L:' + id + 'dt'] = (tr.p * 100).toFixed(1) + '%';
    v[id + 'res'] = tr.state === 'open' ? 'open ' + sg(tr.g) : `${W.DONE[tr.state]} ${hhmm(tr.x)} · ${sg(tr.g)}`; v['C:' + id + 'rc'] = 'rs ' + (tr.g >= 0 ? 'bull' : 'bear');
  }
  const tradeWord = (r, tr) => tr.state === 'open' ? (r.long ? 'BUY · open' : 'SELL · open') : W.DONE[tr.state];
  const tradeCls = (r, tr) => tr.state === 'open' ? (r.long ? 'bull' : 'bear') : tr.state === 'target' ? 'bull' : tr.state === 'stop' ? 'bear' : '';
  function edge(el, r, tr) { const o = !!r && tr.state === 'open'; el.classList.toggle('lng', o && r.long); el.classList.toggle('sht', o && !r.long); }
  const recLine = (own, col) => `<div class="sr">This stock: ${own}${col && col.rec ? `<br>All stocks: ${esc(col.rec)}` : ''}</div>`;

  function zTiles(el, S, sn, k) {
    const st = structOf(S, k), wide = (sn.hi / sn.lo - 1) * 100, at = sn.hi > sn.lo ? (sn.px - sn.lo) / (sn.hi - sn.lo) * 100 : 50;
    const trend = st && st.trend ? (st.trend === 'up' ? 'Up ▲' : 'Down ▼') : '—';
    const nx = st ? [st.upLevel != null ? `above ${fmt(st.upLevel)} ${st.trend === 'down' ? 'CHoCH' : 'BOS'}` : '', st.dnLevel != null ? `below ${fmt(st.dnLevel)} ${st.trend === 'up' ? 'CHoCH' : 'BOS'}` : ''].filter(Boolean).join(' · ') : '';
    zone(el, 'tiles', () => [['VWAP', 'vw', 'vws'], ['OI vs yesterday', 'oi', 'ois'], ['RVOL', 'rv', 'rvs'], ['Day range', 'dr', 'drs'], ['Structure · 5m', 'stt', 'sts']]
      .map(x => `<div class="tile"><span class="k">${x[0]}</span><b data-b="${x[1]} C:${x[1]}c"></b><span data-b="${x[2]} C:${x[2]}c"></span></div>`).join(''), {
      vw: fmt(sn.vwap), vws: `price ${Math.abs((sn.px / sn.vwap - 1) * 100).toFixed(2)} % ${sn.px >= sn.vwap ? 'above' : 'below'}`, 'C:vwsc': sn.px >= sn.vwap ? 'bull' : 'bear',
      oi: sg(sn.oi), ois: sn.oiLabel.toLowerCase(), 'C:oisc': sn.oiCls,
      rv: sn.rvol == null ? '—' : sn.rvol.toFixed(2) + '×', rvs: 'of its 20-day pace',
      dr: `${fmt(sn.lo)} – ${fmt(sn.hi)}`, drs: `${wide.toFixed(2)} % wide · price at ${at.toFixed(0)} % of it`,
      stt: trend, 'C:sttc': st && st.trend ? (st.trend === 'up' ? 'bull' : 'bear') : '', sts: nx || (st && st.trend ? 'no unbroken swing right now' : ST ? 'no swing yet' : '—')
    });
  }
  function zLine(el, S, sn, c, up, k) {
    const L = up ? S.ph : S.pl, nm = up ? 'PDH' : 'PDL', tT = up ? S.ev.phT : S.ev.plT, touched = tT >= 0 && tT < k, note = c.note || null;
    const far = up ? sn.hi : sn.lo;
    zone(el, [c.w, c.cls, note ? note.m : '', touched ? tT : ''].join('|'), () => `<div class="sh"><b>${nm} · yesterday's ${up ? 'high' : 'low'}</b>${pill(c.cls === 'mut' ? '' : c.cls, c.w)}</div>`
      + `<div class="sl"><b>${fmt(L)}</b> · the price is <b data-b="dist"></b> from it</div>`
      + (touched ? `<div class="sl sx">First traded ${up ? 'above' : 'below'} it at ${hhmm(tT)}${note ? `, 5-minute close ${up ? 'above' : 'below'} at <b>${hhmm(note.m)}</b>` : ', no 5-minute close through it yet'}.</div><div class="sl">furthest ${up ? 'above' : 'below'}: <b data-b="far"></b> (<span data-b="farp"></span>)</div>`
        : `<div class="sl sx mut">Not touched today.</div>`)
      + recLine(W.record((D.hist[S.s] || {})[nm + ' break'], true), D.cols[up ? 'pdh_brk' : 'pdl_brk']),
      { dist: sg(c.dist), far: fmt(far), farp: sg((far / L - 1) * 100) });
  }
  function zFade(el, S, sn, c, up, k) {
    const nm = up ? 'PDH fade' : 'PDL fade', rec = recLine(W.record((D.hist[S.s] || {})[nm]), D.cols[up ? 'pdh_fade' : 'pdl_fade']);
    const head = (cls, w) => `<div class="sh"><b>${nm} · ${up ? 'short back under PDH' : 'long back over PDL'}</b>${pill(cls, w)}</div>`;
    if (c.row) {
      const r = c.row, tr = c.tr, v = {}; tradeVals(v, tr, 'f'); edge(el, r, tr);
      zone(el, ['t', r.ref, tr.state, k > r.m, W.rowSig(r)].join('|'), () => head(tradeCls(r, tr), tradeWord(r, tr)) + tradeHTML(r, tr, 'f', k)
        + (r.story ? `<div class="sl sx">Broke ${up ? 'above' : 'below'} at ${esc(r.story.break_at)}, ran to ${fmt(r.story.run_px)} (${sg(r.story.run_pct, 1)}), first 5-minute close back ${up ? 'below' : 'above'} at ${hhmm(r.m)}.</div>` : '') + rec, v);
      return;
    }
    edge(el, null);
    const note = c.note || null, L = up ? S.ph : S.pl, run = Math.max(0, up ? (sn.hi / L - 1) * 100 : (1 - sn.lo / L) * 100), need = up ? 0.3 : 1;
    const s1 = !!note, s2 = run > need, closed = !up && k >= 105, low = sn.px <= 1000, win = !up && k >= 5 && k < 105;
    const step = (ok, text) => `<div class="sl sx"><span class="${ok ? 'bull' : 'mut'}">${ok ? '✓' : '○'}</span> ${text}</div>`;
    zone(el, ['w', s1 ? note.m : 0, s2, closed, low, win, c.w].join('|'), () => head(c.watch ? 'am' : '', c.watch ? 'watching' : closed ? 'closed for today' : low ? 'not at this price' : 'waiting')
      + step(s1, `5-minute close ${up ? 'above PDH' : 'below PDL'}${s1 ? ` at <b>${hhmm(note.m)}</b>` : ''}`)
      + step(s2, `ran more than ${need} % past it: <b data-b="run"></b> so far`)
      + step(false, `first 5-minute close back ${up ? 'below' : 'above'} it: ${up ? 'SELL' : 'BUY'}, stop at the day's ${up ? 'high' : 'low'}, target the previous close <b>${fmt(S.pc)}</b>`)
      + (up ? '' : step(win, 'only between 09:20 and 11:00' + (closed ? ' (over)' : '')))
      + (low ? `<div class="sl sx mut">Only for a stock above ₹1,000.</div>` : '') + rec, { run: run.toFixed(2) + ' %' });
  }
  function zIO(el, S, sn, c, k) {
    const h = D.hist[S.s] || {};
    const rec = `<div class="sr">This stock, long: ${W.record(h['Inside open long'])}<br>This stock, short: ${W.record(h['Inside open short'])}</div>`;
    const head = (cls, w) => `<div class="sh"><b>Inside open · 09:20</b>${pill(cls, w)}</div>`;
    if (c.row) {
      const r = c.row, tr = c.tr, v = {}; tradeVals(v, tr, 'i'); edge(el, r, tr);
      const mk = r.mkt === 'with' ? 'with the market' : r.mkt === 'against' ? 'against the market' : r.mkt ? 'market mixed' : '';
      zone(el, ['t', r.ref, tr.state, k > r.m, W.rowSig(r)].join('|'), () => head(tradeCls(r, tr), (r.star ? '★ ' : '') + tradeWord(r, tr)) + tradeHTML(r, tr, 'i', k)
        + `<div class="sl sx">${[r.rank ? `${r.star ? '★ ' : ''}${ord(r.rank)} strongest of ${r.of}` : '', mk, `first five minutes inside yesterday's range, ${r.long ? 'above' : 'below'} VWAP at 09:20`].filter(Boolean).join(' · ')}</div>` + rec, v);
      return;
    }
    edge(el, null);
    if (c.w === 'deciding…') { zone(el, 'wait', () => head('am', 'deciding…') + '<div class="sl sx">The 09:20 list is being read. If this stock gets an alarm it shows here within the minute.</div>' + rec, {}); return; }
    if (k < D.fire) {
      const inside = sn.hi < S.ph && sn.lo > S.pl, low = sn.px <= 2000;
      zone(el, ['pre', inside, low].join('|'), () => head(inside && !low ? 'am' : '', low ? 'not at this price' : inside ? 'inside so far' : 'already outside')
        + `<div class="sl">first five minutes so far: high <b data-b="hi"></b> · low <b data-b="lo"></b></div>`
        + `<div class="sl sx">Needs both inside yesterday's range (${fmt(S.pl)} to ${fmt(S.ph)}) and a price above ₹2,000 at 09:20.</div>`
        + `<div class="sl sx">Side by VWAP at 09:20, now: <b data-b="side"></b></div>` + rec,
        { hi: fmt(sn.hi), lo: fmt(sn.lo), side: sn.px >= sn.vwap ? 'above, so long to PDH' : 'below, so short to PDL' });
      return;
    }
    zone(el, 'none|' + c.d, () => head('', 'no alarm') + `<div class="sl sx">Today: ${esc(c.w === '—' ? 'the price was under ₹2,000 at 09:20' : c.d)}.</div>` + rec, {});
  }
  function zPat(el, S, sn, c, k, E) {
    const list = c.list || [], show = list.slice(0, 3), v = {}, shape = [], parts = [];
    let gone = 0; E.pats.forEach(p => { const q = W.patState(p, k); if (q && q.s === 'gone') gone++; });
    show.forEach((it, i) => {
      const p = it.p, q = it.q, id = 'p' + i, long = p.side === 'long', nm = W.KIND[p.kind] || p.kind, T = p.t1 != null ? p.t1 : p.t2;
      const conf = W.patNote(p, q.s);                                          // its score and record as of the state it is in
      if (q.s === 'forming' || q.s === 'retest') {
        const base = p.pts && p.pts.length ? (long ? Math.min.apply(null, p.pts.map(x => x[1])) : Math.max.apply(null, p.pts.map(x => x[1]))) : p.neck;
        const span = long ? p.neck - base : base - p.neck, pg = span > 0 ? Math.max(0, Math.min(1, (long ? sn.px - base : base - sn.px) / span)) : 0;
        v['W:' + id + 'pg'] = (pg * 100).toFixed(0) + '%'; v[id + 'aw'] = Math.abs((sn.px / p.neck - 1) * 100).toFixed(2) + ' %'; shape.push(p.id + q.s);
        parts.push(() => `<div class="pt"><div class="ph"><b>${esc(nm)}</b>${pill('am', q.s)}</div><div class="sl">needs a 5-minute close ${long ? 'above' : 'below'} <b>${fmt(p.neck)}</b> · the price is <b data-b="${id}aw"></b> away</div>`
          + `<div class="pg"><i data-b="W:${id}pg"></i></div><div class="sl sx mut">${[`since ${hhmm(p.f)}`, conf].filter(Boolean).join(' · ')}</div></div>`);
        return;
      }
      const r = Object.assign({ long, entry: p.entry, stop: p.stop, tgt: T, m: p.t }, p.row ? { rr: p.row.rr, sh: p.row.sh, risk: p.row.risk, gate: p.row.gate, odds: p.row.odds, past: p.row.past } : {});
      const tr = p.res && p.t != null && T != null ? W.trade(W.patTrade(p), k, sn.px) : null;
      if (!tr) { shape.push(p.id + q.s); parts.push(() => `<div class="pt"><div class="ph"><b>${esc(nm)}</b>${pill(q.s === 'failed' ? 'bear' : '', q.s)}</div><div class="sl sx mut">${conf}</div></div>`); return; }
      tradeVals(v, tr, id); shape.push(p.id + q.s + tr.state + (k > p.t) + W.rowSig(p.row));
      const failed = q.s === 'failed' && tr.state === 'open';
      parts.push(() => `<div class="pt"><div class="ph"><b>${esc(nm)}</b>${pill(failed ? 'bear' : tradeCls(r, tr), failed ? 'failed ' + hhmm(q.m) : tr.state === 'target' ? 'T1 reached' : tradeWord(r, tr))}</div>`
        + tradeHTML(r, tr, id, k, 'T1') + `<div class="sl sx mut">${[p.t1 != null && p.t2 != null && p.t2 !== p.t1 ? `T2 ${fmt(p.t2)} (runner)` : '', conf].filter(Boolean).join(' · ')}</div></div>`);
    });
    zone(el, shape.join('/') + '|' + list.length + '|' + gone, () => `<div class="sh"><b>Patterns · 5-minute</b>${pill(c.forming ? 'am' : c.cls === 'mut' ? '' : c.cls, list.length ? `${list.length} on the list` : 'none now')}</div>`
      + (parts.length ? parts.map(f => f()).join('') : `<div class="sl sx mut">No shape on this stock at this minute.</div>`)
      + (list.length > show.length ? `<div class="sl sx mut">+ ${list.length - show.length} more on the list (older ones)</div>` : '')
      + (gone ? `<div class="sr">${gone} earlier ${gone === 1 ? 'shape' : 'shapes'} today dropped without a trigger.</div>` : ''), v);
  }
  function zOth(el, S, sn, k, E) {
    const rows = W.others(E, k); el.hidden = !rows.length; if (!rows.length) { if (el._s !== undefined) el._s = ''; return; }
    const v = {}, shape = [], parts = [];
    rows.slice(-2).forEach((r, i) => {
      const tr = W.trade(r, k, sn.px), id = 'o' + i; tradeVals(v, tr, id); shape.push(r.ref + tr.state + (k > r.m) + W.rowSig(r));
      parts.push(() => `<div class="pt"><div class="ph"><b>${esc(r.setup)}</b>${pill(tradeCls(r, tr), tradeWord(r, tr))}</div>${tradeHTML(r, tr, id, k)}<div class="sl sx mut">This stock: ${W.record((D.hist[S.s] || {})[r.setup])}</div></div>`);
    });
    zone(el, shape.join('/'), () => `<div class="sh"><b>Other alarms today</b>${pill('', rows.length + (rows.length === 1 ? ' alarm' : ' alarms'))}</div>` + parts.map(f => f()).join(''), v);
  }
  function zUsual(el, S, sn, k) {
    if (!S.U || !S.F) { zone(el, 'none', () => `<div class="sh"><b>Usual move</b>${pill('', 'no record yet')}</div><div class="sl sx mut">Fewer than 20 stored sessions before this day, so there is no usual move for this stock yet.</div>`, {}); return; }
    const side = up => {
      const U = up ? S.U : S.F, hist = up ? S.hu : S.hd, sc = Math.max(Math.max.apply(null, hist), 2.2 * U), id = up ? 'u' : 'd';
      return `<div><div class="gh2"><span>${up ? 'Rise from the day\'s low' : 'Fall from the day\'s high'}</span><b><span data-b="${id}v"></span> · <span data-b="${id}x C:${id}xc"></span></b></div>`
        + `<div class="gau ${up ? 'u' : 'dn'}"><i class="gf" data-b="W:${id}w"></i><i class="gt" style="left:40%" title="its usual ${up ? 'rise' : 'fall'}"></i><i class="gt x2" style="left:80%" title="twice it"></i></div>`
        + `<div class="gs">usual ${up ? 'rise' : 'fall'} <b class="fg">${U.toFixed(2)} %</b> · usual ${up ? 'high' : 'low'} now <b class="fg" data-b="${id}l"></b><br><span data-b="${id}r"></span></div>`
        + `<div class="hs ${up ? 'u' : 'dn'}">${hist.map(x => `<i class="y" style="height:${Math.max(4, x / sc * 100).toFixed(0)}%" title="${(+x).toFixed(2)} %"></i>`).join('')}<i class="td" data-b="H:${id}h" title="today so far"></i><i class="av" style="bottom:${(U / sc * 100).toFixed(0)}%"></i></div></div>`;
    };
    const val = (up, v) => {
      const U = up ? S.U : S.F, hist = up ? S.hu : S.hd, sc = Math.max(Math.max.apply(null, hist), 2.2 * U), id = up ? 'u' : 'd', leg = up ? sn.legU : sn.legD, x = up ? sn.ru : sn.rd;
      const e1 = up ? S.ev.u1 : S.ev.d1, e2 = up ? S.ev.u2 : S.ev.d2;
      v[id + 'v'] = leg.toFixed(2) + ' %'; v[id + 'x'] = mult(x); v['C:' + id + 'xc'] = x >= 1 ? 'am' : 'mut'; v['W:' + id + 'w'] = Math.min(100, x / 2.5 * 100).toFixed(1) + '%';
      v[id + 'l'] = fmt(up ? sn.uh : sn.ul); v['H:' + id + 'h'] = Math.max(4, Math.min(100, leg / sc * 100)).toFixed(0) + '%';
      v[id + 'r'] = e1 >= 0 && e1 < k ? `reached at ${hhmm(e1 + 1)}` + (e2 >= 0 && e2 < k ? ` · twice it at ${hhmm(e2 + 1)}` : '') : leg >= U ? 'touched · no one-minute close there yet' : `not reached yet · ${(U - leg).toFixed(2)} % to go`;
    };
    const v = {}; val(true, v); val(false, v);
    zone(el, 'um', () => `<div class="sh"><b>Usual move · average of its last 20 sessions</b></div><div class="gg">${side(true)}${side(false)}</div>`
      + `<div class="sr">Bars: its biggest rise and fall inside each of the last 20 sessions, oldest first; amber is today so far; the dashed line is the average. The marks on the gauges are 1× and 2×. A record of past sessions, not a forecast.</div>`, v);
  }
  function zLadder(el, S, sn) {
    const L = W.ladder(S, sn), v = {}; L.forEach((r, i) => { v['p' + i] = fmt(r.px); v['d' + i] = r.label === 'NOW' ? '' : sg(r.dist); });
    zone(el, L.map(r => r.label).join('|'), () => `<div class="sh"><b>Levels now</b></div><div class="ld">` + L.map((r, i) => `<div class="lr ${r.cls}"><span>${r.label}</span><b data-b="p${i}"></b><i data-b="d${i}"></i></div>`).join('') + '</div>', v);
  }
  function zStory(el, S, k, E) {
    const all = E.story; let n = 0; while (n < all.length && all[n].m <= k) n++;
    const was = el._n == null ? n : el._n; el._n = n;
    zone(el, 's' + n + '|' + E.sk, () => `<div class="sh"><b>Story · today</b>${pill('', n ? n + (n === 1 ? ' line' : ' lines') : 'nothing yet')}</div>`
      + (n ? all.slice(0, n).reverse().map((x, i) => `<div class="so ${x.cls === 'mut' ? 'mut' : ''}${!quiet && i < n - was ? ' nw' : ''}" data-m="${x.m}" title="Jump the clock to ${hhmm(x.m)}"><i class="sd ${x.cls}"></i><time>${hhmm(x.m)}</time><div>${esc(x.text)}</div></div>`).join('')
        : `<div class="sl sx mut">Alarms, patterns and usual-move marks of this stock appear here as the clock passes them.</div>`), {});
  }

  // ---------- entry & exit: every trade of the stock and the plans still waiting; the ticket that is open is the one on the chart ----------
  const sideCls = t => t.long ? 'bull' : 'bear';
  const resText = t => t.state === 'open' ? 'open ' + sg(t.g) : `${W.DONE[t.state]} ${hhmm(t.x)} · ${sg(t.g)}`;
  const resCls = t => t.state === 'open' ? (t.g >= 0 ? 'bull' : 'bear') : t.state === 'target' ? 'bull' : t.state === 'stop' ? 'bear' : 'mut';
  const rrText = v => v == null || !isFinite(v) ? '—' : '1:' + (v >= 10 ? v.toFixed(0) : v.toFixed(2));
  const leg = (t, p) => sg((t.long ? p / t.entry - 1 : 1 - p / t.entry) * 100);          // the result at a price, from the entry
  function zEE(n, S, sn, tks, k) {
    const key = tks.map(t => t.id).join('|');
    if (n.tkey !== key) { const first = n.tkey == null; n.tkey = key; n.sel = null; if (!first && !quiet) { const a = n.ee.classList.contains('flash'); n.ee.classList.toggle('flash', !a); n.ee.classList.toggle('flash2', a); } }
    const vis = n.more ? tks : tks.slice(0, 5), cur = vis.find(t => t.id === n.sel) || vis[0] || null; n.cur = cur;
    const v = {}, shape = [n.more ? 'm' : '', tks.length], parts = [];
    let nO = 0, nW = 0; tks.forEach(t => { if (t.kind === 'wait') nW++; else if (t.state === 'open') nO++; }); const nD = tks.length - nO - nW;
    vis.forEach((t, i) => {
      const id = 't' + i, on = t === cur, word = t.long ? 'BUY' : 'SELL', nm = esc(on ? t.name : t.short || t.name), tid = esc(t.id);
      if (t.kind === 'wait') {
        const away = t.level != null ? Math.abs((sn.px / t.level - 1) * 100) : null, side = t.level != null && sn.px >= t.level ? 'above' : 'below', io = t.id === 'w:io', pat = t.what === 'neckline';
        shape.push(t.id, on ? 'x' : '', t.long ? 'L' : 'S', t.armed ? 1 : 0);
        if (!on) { v[id + 'r'] = away != null ? away.toFixed(2) + ' % away' : 'at ' + hhmm(D.fire);
          parts.push(() => `<div class="tl1 wait" data-t="${tid}" role="button" tabindex="0" title="${io ? 'Decided at ' + hhmm(D.fire) : `On a 5-minute close ${t.dir} ${fmt(t.level)}`}"><span class="sdw am">${word}?</span><b>${nm}</b><span class="te">${io ? 'waiting' : `<i>5m close </i>${t.dir === 'below' ? '&lt;' : '&gt;'} ${fmt(t.level)}`}</span><span class="tr am" data-b="${id}r"></span></div>`); return; }
        const say = io ? `Decided at ${hhmm(D.fire)}: BUY if the price is above VWAP then, SELL if it is below. As it stands: ${word}.`
          : pat ? `Triggers on a 5-minute close ${t.dir} the neckline${t.retest ? ' (a retest of a shape that failed)' : ''}.`
          : t.armed ? `Rings on the first 5-minute close back ${t.dir} ${t.what}${t.long ? ', until 11:00' : ''}.`
          : `Closed back ${t.dir} ${t.what} without an alarm. It needs a 5-minute close ${t.long ? 'below' : 'above'} ${t.what} again, then a close back ${t.dir}${t.long ? ', before 11:00' : ''}.`;
        v.wd = io ? `${word} as it stands` : pat ? `neckline · ${away.toFixed(2)} % away` : `${t.what} · price ${away.toFixed(2)} % ${side}`;
        v.ws = fmt(t.stop); v.wt = fmt(t.tgt); v.wr = rrText(t.rr); v.wn = t.need ? t.need.charAt(0).toUpperCase() + t.need.slice(1) + '.' : '';
        parts.push(() => `<div class="tx wait" data-t="${tid}"><div class="th"><span class="sdw am">${word}?</span><b>${nm}</b>${pill('am', io ? 'decided ' + hhmm(D.fire) : pat ? (t.retest ? 'retest' : 'forming') : 'watching')}</div>`
          + `<div class="ts">${esc(say)} <span data-b="wn"></span></div>`
          + `<div class="tg"><div><span class="k">Entry</span><b>${io ? 'at ' + hhmm(D.fire) : (t.dir === 'below' ? '&lt; ' : '&gt; ') + fmt(t.level)}</b><i data-b="wd"></i></div>`
          + `<div><span class="k">Stop</span><b class="bear" data-b="ws"></b><i>${esc(t.stopNote || 'set when it formed')}</i></div>`
          + `<div><span class="k">${t.tl === 'T1' ? 'Target T1' : 'Target'}</span><b class="bull" data-b="wt"></b><i>${esc(t.tgtNote || 'measured move')}</i></div>`
          + `<div><span class="k">R:R</span><b data-b="wr"></b><i>${io ? 'at this price' : pat ? 'from neckline' : 'at best'}</i></div></div></div>`);
        return;
      }
      const open = t.state === 'open', rc = resCls(t);
      shape.push(t.id, on ? 'x' : '', t.state, t.failed != null ? 'f' : '', W.rowSig(t));
      if (!on) { v[id + 'r'] = open ? 'open ' + sg(t.g) : `${W.DONE[t.state]} ${sg(t.g)}`; v['C:' + id + 'c'] = 'tr ' + rc;
        parts.push(() => `<div class="tl1 ${open ? 'open' : 'done'}" data-t="${tid}" role="button" tabindex="0"><span class="sdw ${sideCls(t)}">${word}</span><b>${nm}</b><span class="te">${hhmm(t.m)}<i> · ${fmt(t.entry)}</i></span><span data-b="${id}r C:${id}c"></span></div>`); return; }
      const odds = t.board && t.odds && k > t.m; shape.push(odds ? 'o' : '');
      v.xr = resText(t); v['C:xc'] = 'pill ' + (rc === 'mut' ? '' : rc) + (open ? ' lv' : '');
      v['L:xfl'] = (Math.min(t.p, t.pe) * 100).toFixed(1) + '%'; v['W:xfw'] = (Math.abs(t.p - t.pe) * 100).toFixed(1) + '%'; v['C:xfc'] = 'fl' + (t.g < 0 ? ' bad' : ''); v['L:xdt'] = (t.p * 100).toFixed(1) + '%';
      const foot = t.board ? [t.rr != null ? 'R:R ' + rrText(+t.rr) : '', t.sh ? `${t.sh} sh · ₹${fmt(t.risk, 0)} at risk` : '', t.gate ? `<em class="${t.gate === 'PASS' ? 'bull' : 'bear'}">${esc(t.gate)}</em>` : ''].filter(Boolean).join(' · ')
        : 'A pattern trigger that did not ring on the Alarms board: no size and no replay odds.';
      parts.push(() => `<div class="tx ${open ? (t.long ? 'lng' : 'sht') : 'done'}" data-t="${tid}"><div class="th"><span class="sdw ${sideCls(t)}">${word}</span><b>${nm}</b><span data-b="xr C:xc"></span></div>`
        + `<div class="tg"><div><span class="k">Entry</span><b>${fmt(t.entry)}</b><i>${hhmm(t.m)}</i></div>`
        + `<div><span class="k">Stop</span><b class="bear">${fmt(t.stop)}</b><i>${leg(t, t.stop)}</i></div>`
        + `<div><span class="k">${t.tl === 'T1' ? 'Target T1' : 'Target'}</span><b class="bull">${fmt(t.tgt)}</b><i>${leg(t, t.tgt)}</i></div>`
        + (open ? `<div><span class="k">Exit</span><b class="mut">not yet</b><i>flat by ${hhmm(D.flat)}</i></div>`
          : `<div><span class="k">Exit</span><b class="${t.state === 'target' ? 'bull' : t.state === 'stop' ? 'bear' : ''}">${fmt(t.xp)}</b><i>${W.DONE[t.state]} ${hhmm(t.x)}</i></div>`) + '</div>'
        + `<div class="tk ${t.state}"><i class="en" style="left:${(t.pe * 100).toFixed(1)}%"></i><i class="fl" data-b="L:xfl W:xfw C:xfc"></i><i class="dt" data-b="L:xdt"></i></div>`
        + `<div class="tf">${foot}${t.failed != null && open ? ` · the pattern failed at ${hhmm(t.failed)}, its stop is not touched` : ''}</div>`
        + (odds ? `<div class="tf sx">Replays of its past sessions: ${t.tl === 'T1' ? 'T1' : 'target'} first <b>${(+t.odds[0]).toFixed(0)} %</b>, stop first <b>${(+t.odds[1]).toFixed(0)} %</b> · ${WORD[t.odds[2]] || ''}${dots(t.past)}</div>` : '') + '</div>');
    });
    v.ec = [nO ? nO + ' open' : '', nW ? nW + ' waiting' : '', nD ? nD + ' closed' : ''].filter(Boolean).join(' · ');
    if (!tks.length) { const dh = (S.ph / sn.px - 1) * 100, dl = (S.pl / sn.px - 1) * 100;
      v.n1 = `PDH ${fmt(S.ph)} is ${Math.abs(dh).toFixed(2)} % ${dh >= 0 ? 'above' : 'below'} the price · PDL ${fmt(S.pl)} is ${Math.abs(dl).toFixed(2)} % ${dl >= 0 ? 'above' : 'below'}.`; }
    const sh = shape.join('|'), fresh = n.ee._s !== sh;
    zone(n.ee, sh, () => `<div class="eh"><span class="k">Entry &amp; exit</span><span class="ec" data-b="ec"></span>${tks.length > 1 ? '<span class="eh2">touch a line to see it on the chart</span>' : ''}</div>`
      + (tks.length ? parts.map(f => f()).join('') : `<div class="tn">No entry on this stock so far today and no plan waiting. <span data-b="n1"></span></div>`)
      + (tks.length > 5 ? `<button class="tm" data-more="1">${n.more ? 'show fewer' : `+ ${tks.length - 5} earlier`}</button>` : ''), v);
    if (fresh) n.ee.classList.toggle('more', n.ee.scrollHeight > n.ee.clientHeight + 6);         // more lines than the box shows: its foot fades
  }

  // ---------- canvases ----------
  function colors() { const cs = getComputedStyle(document.documentElement), g = n => cs.getPropertyValue(n).trim();
    return { bg: g('--bg'), panel: g('--panel'), panel2: g('--panel2'), fg: g('--fg'), muted: g('--muted'), line: g('--line'), bull: g('--bull'), bear: g('--bear'), amber: g('--amber'), vwap: g('--vwap') }; }
  function fit(cv) {
    const w = cv.clientWidth, h = cv.clientHeight, dpr = window.devicePixelRatio || 1; if (!w || !h) return null;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const x = cv.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, h); return { x, w, h };
  }
  function rr(x, X, Y, w, h, r) { x.beginPath(); x.moveTo(X + r, Y); x.arcTo(X + w, Y, X + w, Y + h, r); x.arcTo(X + w, Y + h, X, Y + h, r); x.arcTo(X, Y + h, X, Y, r); x.arcTo(X, Y, X + w, Y, r); x.closePath(); }
  function drawSpark(cv, S, sn, C) {
    const f = fit(cv); if (!f) return; const { x, w, h } = f, k = sn.k, a = Math.max(0, k - 60), pts = [];
    for (let i = a; i < k && i < END; i++) pts.push(S.c[i]); pts.push(sn.px);
    let lo = Math.min.apply(null, pts), hi = Math.max.apply(null, pts); if (hi - lo < sn.px * 0.0005) { hi += sn.px * 0.0005; lo -= sn.px * 0.0005; }
    const X = i => 1 + (pts.length > 1 ? i / (pts.length - 1) : 1) * (w - 5), Y = p => 3 + (1 - (p - lo) / (hi - lo)) * (h - 6), col = sn.pct >= 0 ? C.bull : C.bear;
    x.beginPath(); pts.forEach((p, i) => { if (i) x.lineTo(X(i), Y(p)); else x.moveTo(X(i), Y(p)); }); x.strokeStyle = col; x.lineWidth = 1.4; x.lineJoin = 'round'; x.stroke();
    x.beginPath(); x.arc(X(pts.length - 1), Y(sn.px), 2.2, 0, 6.3); x.fillStyle = col; x.fill();
  }
  // Labels in rows without overlap: each takes the first row with room, else it is pushed right in the last one.
  function place(x, items, rows, w) {
    items.sort((p, q) => p.X - q.X); const ends = rows.map(() => -1e9);
    items.forEach(it => { const tw = x.measureText(it.text).width; let L = Math.max(2, Math.min(w - tw - 2, it.X - tw / 2)), r = 0;
      while (r < rows.length - 1 && L < ends[r] + 8) r++; if (L < ends[r] + 8) L = Math.min(w - tw - 2, ends[r] + 8); it.L = L; it.y = rows[r]; it.tw = tw; ends[r] = L + tw; });
  }
  // Where the price is: yesterday's range, today's range, VWAP, the usual high and low, and now.
  function drawPos(cv, S, sn, C) {
    const f = fit(cv); if (!f) return; const { x, w, h } = f, vals = [S.pl, S.ph, S.pc, sn.lo, sn.hi, sn.vwap]; if (sn.uh != null) vals.push(sn.uh, sn.ul);
    let a = Math.min.apply(null, vals), b = Math.max.apply(null, vals); const pad = Math.max((b - a) * 0.07, a * 0.0008); a -= pad; b += pad;
    const X = p => 10 + (p - a) / (b - a) * (w - 20), y = 48, slim = w < 470;
    x.fillStyle = C.line; rr(x, 10, y - 3, w - 20, 6, 3); x.fill();
    x.globalAlpha = .1; x.fillStyle = C.fg; rr(x, X(S.pl), y - 11, Math.max(2, X(S.ph) - X(S.pl)), 22, 4); x.fill(); x.globalAlpha = 1;             // yesterday's range
    x.globalAlpha = .75; x.fillStyle = sn.pct >= 0 ? C.bull : C.bear; rr(x, X(sn.lo), y - 4, Math.max(3, X(sn.hi) - X(sn.lo)), 8, 4); x.fill(); x.globalAlpha = 1;   // today's range
    x.font = `500 10.5px ${MONO}`; x.textBaseline = 'alphabetic';
    const tick = (p, col, up, dash) => { x.save(); x.strokeStyle = col; x.lineWidth = 1.5; if (dash) x.setLineDash(dash); x.beginPath(); x.moveTo(X(p), y + (up ? -14 : 14)); x.lineTo(X(p), y + (up ? 8 : -8)); x.stroke(); x.restore(); };
    const top = [{ X: X(S.pl), text: slim ? 'PDL' : 'PDL ' + fmt(S.pl), col: C.bear, p: S.pl }, { X: X(S.pc), text: slim ? 'PC' : 'prev close ' + fmt(S.pc), col: C.muted, p: S.pc }, { X: X(S.ph), text: slim ? 'PDH' : 'PDH ' + fmt(S.ph), col: C.bull, p: S.ph }];
    const bot = [{ X: X(sn.vwap), text: slim ? 'VWAP' : 'VWAP ' + fmt(sn.vwap), col: C.vwap, p: sn.vwap }];
    if (sn.uh != null) bot.push({ X: X(sn.ul), text: slim ? 'usual low' : 'usual low ' + fmt(sn.ul), col: C.amber, p: sn.ul, dash: [3, 2] }, { X: X(sn.uh), text: slim ? 'usual high' : 'usual high ' + fmt(sn.uh), col: C.amber, p: sn.uh, dash: [3, 2] });
    place(x, top, [24, 11], w); place(x, bot, [76, 90], w);
    top.forEach(it => { tick(it.p, it.col, true); x.fillStyle = it.col; x.fillText(it.text, it.L, it.y); if (it.y < 20) { x.strokeStyle = it.col; x.globalAlpha = .4; x.lineWidth = 1; x.beginPath(); x.moveTo(X(it.p), 14); x.lineTo(X(it.p), y - 14); x.stroke(); x.globalAlpha = 1; } });
    bot.forEach(it => { tick(it.p, it.col, false, it.dash); x.fillStyle = it.col; x.fillText(it.text, it.L, it.y); if (it.y > 80) { x.strokeStyle = it.col; x.globalAlpha = .4; x.lineWidth = 1; x.beginPath(); x.moveTo(X(it.p), y + 14); x.lineTo(X(it.p), 80); x.stroke(); x.globalAlpha = 1; } });
    const nx = X(sn.px); x.beginPath(); x.arc(nx, y, 10, 0, 6.3); x.fillStyle = C.amber; x.globalAlpha = .28; x.fill(); x.globalAlpha = 1;
    x.beginPath(); x.arc(nx, y, 5.5, 0, 6.3); x.fillStyle = C.fg; x.fill(); x.lineWidth = 2; x.strokeStyle = C.panel2; x.stroke();
  }
  function tri(x, cx, cy, s, up, col, fill) { x.beginPath(); x.moveTo(cx, cy + (up ? -s : s)); x.lineTo(cx - s, cy + (up ? s * .8 : -s * .8)); x.lineTo(cx + s, cy + (up ? s * .8 : -s * .8)); x.closePath(); if (fill) { x.fillStyle = col; x.fill(); } else { x.strokeStyle = col; x.lineWidth = 1.2; x.stroke(); x.lineWidth = 1; } }
  const same = (a, b) => Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 5e-6;
  const vol = n => n >= 1e7 ? (n / 1e7).toFixed(2) + ' cr' : n >= 1e5 ? (n / 1e5).toFixed(1) + ' L' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(Math.round(n));
  function halo(x, text, X, Y, col, bg) { x.save(); x.lineWidth = 3.5; x.lineJoin = 'round'; x.strokeStyle = bg; x.strokeText(text, X, Y); x.restore(); x.fillStyle = col; x.fillText(text, X, Y); }
  // A few words on a plate of the chart's own colour, so no line runs through them.
  function plate(x, text, X, Y, col, bg) { const w = x.measureText(text).width; x.save(); x.globalAlpha = .88; x.fillStyle = bg; rr(x, X - 4, Y - 7.5, w + 8, 15, 4); x.fill(); x.restore(); x.fillStyle = col; x.fillText(text, X, Y + .5); }
  // Where the candle-size buttons over the chart's top left corner end, measured once per width of chart.
  function tfBox(cv) {
    const key = cv.clientWidth + '|' + TFE;
    if (cv._tk !== key) { const el = cv.parentNode.querySelector('.tfs'); cv._tk = key; cv._tb = el && el.offsetWidth ? { r: el.offsetLeft + el.offsetWidth, b: el.offsetTop + el.offsetHeight } : { r: 0, b: 0 }; }
    return cv._tb;
  }
  // The day in candles of the size on show (5, 15 or 75 minutes) with volume, VWAP, yesterday's lines and the usual high and
  // low still ahead; for the two bigger sizes the stored sessions before the day to its left; every entry and exit so far;
  // and the ticket that is open in the list in full: its entry, stop and target lines, the risk and the reward shaded from
  // the entry to the exit (or to now), or, for a plan still waiting, where its stop and target would be.
  function drawChart(cv, S, sn, E, tks, cur, hover, C) {
    const f = fit(cv); if (!f) return; const { x, w, h } = f, k = sn.k, tf = TF, bars = W.barsTf(S, sn, tf), slim = w < 430, ctl = tfBox(cv);
    const pL = 6, pR = slim ? 70 : 124, pT = Math.max(24, ctl.b + 2), pB = 18, pw = w - pL - pR, ph = h - pT - pB, vh = Math.round(ph * 0.14), prh = ph - vh - 6;
    // Earlier sessions (the bigger sizes only): as many as fit. While they are on their way the day already sits where it will
    // be; when they cannot be read the day has the whole chart.
    const H = histOf(S.s), ns = !H || H.state === 'none' || H.state === 'fail' ? 0 : W.tfFit(tf, pw, H.sessions ? H.sessions.length : W.TF_DAYS[tf]);
    const hb = H && H.state === 'ok' && ns ? histList(H, S.s, ns) : null, days = hb ? H.sessions.slice(-ns) : null;
    const span = W.tfSpan(tf, k), ax = W.tfAxis(tf, ns, span, pL, pw), now = Math.min(END, Math.max(t, k)), bg = C.panel2;
    const vlo = hb ? Math.min(sn.lo, hb.lo) : sn.lo, vhi = hb ? Math.max(sn.hi, hb.hi) : sn.hi;      // the range of every candle on the chart
    // What the price scale must show: the candles' range, the lines near it, and the open ticket's own levels even when they are
    // further away. A line too far to show without flattening the candles is named at the top or the bottom with an arrow.
    const range = Math.max(vhi - vlo, sn.px * 0.002), band = Math.max(range * 0.7, sn.px * 0.008), wide = Math.max(range * 2.2, sn.px * 0.012);
    const trade = cur && cur.kind === 'trade' ? cur : null, plan = cur && cur.kind === 'wait' ? cur : null, lv = [], off = [];
    const add = (p, name, col, o) => { if (p == null || !isFinite(p)) return; o = Object.assign({ p, name, col }, o); const b = o.key ? wide : band;
      (p <= vhi + b && p >= vlo - b ? lv : off).push(o); };
    add(S.ph, 'PDH', C.bull); add(S.pl, 'PDL', C.bear); add(S.pc, 'PC', C.muted, { dash: [2, 3] });
    if (sn.uh != null && sn.uh > sn.px) add(sn.uh, 'U-HI', C.amber, { dash: [6, 3], stub: .8 });
    if (sn.ul != null && sn.ul < sn.px) add(sn.ul, 'U-LO', C.amber, { dash: [6, 3], stub: .8 });
    if (trade) { const a = trade.state === 'open' ? 1 : .5, tn = trade.tl === 'T1' ? 'T1' : 'TGT';
      add(trade.entry, 'ENTRY', C.fg, { key: 1, from: trade.m, alpha: a }); add(trade.stop, 'STOP', C.bear, { key: 1, from: trade.m, dash: [4, 3], alpha: a }); add(trade.tgt, tn, C.bull, { key: 1, from: trade.m, dash: [4, 3], alpha: a }); }
    if (plan) { if (plan.what === 'neckline') add(plan.level, 'NECK', C.amber, { key: 1, stub: .62, dash: [4, 3] });
      add(plan.stop, 'STOP?', C.bear, { stub: .62, dash: [2, 3] }); add(plan.tgt, (plan.tl === 'T1' ? 'T1' : 'TGT') + '?', C.bull, { stub: .62, dash: [2, 3] }); }
    let lo = vlo, hi = vhi; lv.forEach(l => { lo = Math.min(lo, l.p); hi = Math.max(hi, l.p); });
    for (let i = off.length - 1; i >= 0; i--) if (off[i].p >= lo && off[i].p <= hi) lv.push(off.splice(i, 1)[0]);       // the scale reaches it anyway
    const pad = Math.max((hi - lo) * 0.07, sn.px * 0.0006); lo -= pad; hi += pad;
    const X = ax.X, Y = p => pT + (1 - (p - lo) / (hi - lo)) * prh, R = pL + pw, vTop = pT + prh + 6, vBot = pT + ph;
    const pane = () => { x.beginPath(); x.rect(pL, pT - 1, pw, prh + 2); x.clip(); };
    x.font = `500 10px ${MONO}`; x.textBaseline = 'middle'; x.lineWidth = 1;
    const hstep = pw / span * 60 < 34 ? 120 : 60;                              // a very narrow chart names every second hour
    if (!ns) for (let m = 45; m < span; m += 60) { const gx = Math.round(X(m)) + .5; x.strokeStyle = C.line; x.beginPath(); x.moveTo(gx, pT); x.lineTo(gx, vBot); x.stroke(); if ((m - 45) % hstep) continue; x.fillStyle = C.muted; x.textAlign = 'center'; x.fillText(hhmm(m), X(m), h - 8); }
    else {                                                                     // a line where each session begins, and a date under the sessions that have room for one
      const sw = X(0) - X(-END), tw = x.measureText('30 Dec').width, step = W.labelEvery(sw, tw), dl = d => W.dayLabel(d).slice(4);
      for (let s = 1; s <= ns; s++) { const gx = Math.round(X((s - ns) * END)) + .5, day = s === ns;
        x.save(); x.strokeStyle = day ? C.muted : C.line; if (day) { x.globalAlpha = .6; x.setLineDash([2, 3]); } x.beginPath(); x.moveTo(gx, pT); x.lineTo(gx, vBot); x.stroke(); x.restore(); }
      const dx = Math.min(R - tw / 2 - 1, Math.max(X(0) + tw / 2 + 2, X(span / 2)));      // the day's own date, kept inside the chart
      x.textAlign = 'center'; x.fillStyle = C.muted;
      if (days) for (let s = ns - step; s >= 0; s -= step) { const cx = X((s - ns) * END + END / 2); if (cx + tw / 2 + 8 <= dx - tw / 2) x.fillText(dl(days[s]), cx, h - 8); }
      x.fillStyle = C.fg; x.fillText(dl(D.day), dx, h - 8);
    }
    x.textAlign = 'left'; x.strokeStyle = C.line; x.beginPath(); x.moveTo(pL, vTop - 3.5); x.lineTo(R, vTop - 3.5); x.stroke();
    if (trade) {                                                               // risk and reward, from the entry to the exit or to now
      const x0 = X(trade.m), x1 = Math.min(R, Math.max(x0 + 5, X(trade.state === 'open' ? now : trade.x))), ye = Y(trade.entry);
      x.save(); pane(); x.globalAlpha = trade.state === 'open' ? .17 : .1;
      x.fillStyle = C.bear; x.fillRect(x0, Math.min(ye, Y(trade.stop)), x1 - x0, Math.abs(Y(trade.stop) - ye));
      x.fillStyle = C.bull; x.fillRect(x0, Math.min(ye, Y(trade.tgt)), x1 - x0, Math.abs(Y(trade.tgt) - ye)); x.restore();
    }
    const lx0 = ns ? Math.max(pL, X(-END)) : pL, sx0 = ns ? Math.min(X(0), R - 14) : 0;      // beside earlier sessions yesterday's lines begin with yesterday, a short line with the day
    lv.forEach(l => { const y = Math.round(Y(l.p)) + .5, xs = l.from != null ? Math.max(pL, X(l.from)) : l.stub ? Math.max(pL + pw * l.stub, sx0) : lx0;
      x.save(); x.strokeStyle = l.col; x.globalAlpha = (l.alpha || 1) * .85; if (l.dash) x.setLineDash(l.dash); x.beginPath(); x.moveTo(xs, y); x.lineTo(R, y); x.stroke(); x.restore(); });
    if (k > 1) { x.save(); pane(); x.beginPath(); for (let i = 0; i < Math.min(k, END); i++) { const px = X(i + 1), py = Y(S.vw[i]); if (i) x.lineTo(px, py); else x.moveTo(px, py); } x.strokeStyle = C.vwap; x.lineWidth = 1.3; x.stroke(); x.restore(); }
    const cwid = pw / (ax.total / tf), bw = Math.max(1.5, Math.min(cwid * 0.68, 13)); let vmax = hb ? hb.vmax : 0; bars.forEach(b => { vmax = Math.max(vmax, b.v); });
    const mid = m => tf === 5 ? m + 2.5 : Math.floor(m / tf) * tf + tf / 2;                    // the middle of the candle that holds a 5-minute bar
    const candle = (b, cx) => { const up = b.c >= b.o, col = up ? C.bull : C.bear;
      if (vmax && b.v) { const bh = Math.max(1, b.v / vmax * vh); x.globalAlpha = .42; x.fillStyle = col; x.fillRect(cx - bw / 2, vBot - bh, bw, bh); x.globalAlpha = 1; }
      x.strokeStyle = col; x.beginPath(); x.moveTo(Math.round(cx) + .5, Y(b.h)); x.lineTo(Math.round(cx) + .5, Y(b.l)); x.stroke();
      const y1 = Y(Math.max(b.o, b.c)), y2 = Y(Math.min(b.o, b.c)); x.fillStyle = col; x.fillRect(cx - bw / 2, y1, bw, Math.max(1, y2 - y1)); };
    if (hb) hb.bars.forEach(b => candle(b, X(b.m0 + tf / 2)));                 // the sessions before the day
    bars.forEach(b => candle(b, X(b.j * tf + tf / 2)));
    if (cur && cur.pts && cur.pts.length > 1) {                                // the pattern's own points
      x.save(); pane(); x.strokeStyle = C.amber; x.fillStyle = C.amber; x.lineWidth = 1.4; x.globalAlpha = .9; x.beginPath();
      cur.pts.forEach((q, i) => { const px = X(mid(q[0])), py = Y(q[1]); if (i) x.lineTo(px, py); else x.moveTo(px, py); }); x.stroke();
      cur.pts.forEach(q => { x.beginPath(); x.arc(X(mid(q[0])), Y(q[1]), 2.4, 0, 6.3); x.fill(); }); x.restore();
    }
    E.rows.forEach(r => { if (r.m > k || (r.col !== 'pdh_brk' && r.col !== 'pdl_brk')) return; const b = bars[Math.floor((r.m - 1) / tf)]; if (!b) return; const up = r.col === 'pdh_brk';
      tri(x, X(tf === 5 ? r.m - 2.5 : b.j * tf + tf / 2), up ? Y(b.l) + 9 : Y(b.h) - 9, 3.5, up, C.muted, true); });
    tks.forEach(tk => {                                                        // every entry and exit; the open ticket is drawn stronger
      if (tk.kind !== 'trade') return; const on = tk === trade, col = tk.long ? C.bull : C.bear, ex = X(tk.m), ey = Y(tk.entry), s = on ? 5.5 : 4, open = tk.state === 'open';
      const xx = X(open ? now : tk.x), xy = Y(open ? sn.px : tk.xp), rc = tk.state === 'target' ? C.bull : tk.state === 'stop' ? C.bear : C.muted, cy = tk.long ? ey + s : ey - s;
      x.save(); x.beginPath(); x.rect(pL - 3, pT - 3, pw + 6, prh + 6); x.clip();
      if (!on) { x.globalAlpha = .6; x.strokeStyle = C.muted; x.setLineDash([2, 3]); x.beginPath(); x.moveTo(ex, ey); x.lineTo(xx, xy); x.stroke(); x.setLineDash([]); x.globalAlpha = .85; tri(x, ex, cy, s, tk.long, bg, true); tri(x, ex, cy, s, tk.long, col, false); }
      else tri(x, ex, cy, s, tk.long, col, true);
      if (!open) { x.beginPath(); x.arc(xx, xy, on ? 4 : 3, 0, 6.3); x.fillStyle = bg; x.fill(); x.lineWidth = on ? 2 : 1.5; x.strokeStyle = rc; x.stroke(); x.lineWidth = 1; }
      x.restore();
    });
    if (trade) {                                                               // the words at the entry and at the exit
      const col = trade.long ? C.bull : C.bear, ex = X(trade.m), ey = Y(trade.entry), open = trade.state === 'open', top = pT + 9, bot = pT + prh - 9, cl = v => Math.max(top, Math.min(bot, v));
      x.font = `700 9.5px ${MONO}`; const w1 = trade.long ? 'BUY' : 'SELL', t1 = x.measureText(w1).width; let ly = trade.long ? ey + 20 : ey - 20; if (ly > bot || ly < top) ly = trade.long ? ey - 9 : ey + 9;
      const wx = Math.max(pL + 1, Math.min(R - t1 - 2, ex - t1 / 2)), wy = cl(ly);
      halo(x, w1, wx, wy, col, bg);
      const w2 = open ? 'open ' + sg(trade.g) : `${W.DONE[trade.state]} ${sg(trade.g)}`, t2 = x.measureText(w2).width, rc = open ? (trade.g >= 0 ? C.bull : C.bear) : trade.state === 'target' ? C.bull : trade.state === 'stop' ? C.bear : C.fg;
      const good = open ? trade.g >= 0 : trade.state === 'target' || (trade.state === 'flat' && trade.g >= 0), above = trade.long ? good : !good;
      // Beside earlier sessions the day is a few pixels wide and both words land on the same spot: the result then goes to the
      // other side of its price, or one line off the entry's word.
      const clear = (px, py, alt) => { const hit = y => Math.abs(y - wy) < 14 && px - 5 < wx + t1 + 2 && px + t2 + 5 > wx - 2;
        if (!hit(py)) return py; if (!hit(alt)) return alt; const up = cl(wy - 15), dn = cl(wy + 15); return (py <= wy && !hit(up)) || hit(dn) ? up : dn; };
      if (open) {                                                              // beside the candle that is forming, at the price
        const lx = X(Math.min(END, (Math.floor(Math.min(k, END - 1) / tf) + 1) * tf)) + 9, fits = lx + t2 + 5 < R, px = fits ? lx : R - t2 - 6, yy = Y(sn.px);
        plate(x, w2, px, clear(px, cl(yy + (fits ? 0 : above ? -16 : 16)), cl(yy + (above ? 16 : -16))), rc, bg);
      } else { const xx = X(trade.x), xy = Y(trade.xp), px = xx + 10 + t2 > R - 5 ? Math.max(pL + 5, xx - 10 - t2) : xx + 10;
        plate(x, w2, px, clear(px, cl(xy + (above ? -12 : 12)), cl(xy + (above ? 12 : -12))), rc, bg); }
      x.font = `500 10px ${MONO}`;
    }
    // The price axis: one tag per level (levels at the same price share one), the far ones at the top and the bottom with an arrow,
    // and the live price pinned at its own level.
    const tags = [], upT = [], dnT = [];
    lv.slice().sort((p, q) => q.p - p.p).forEach(l => { const last = tags[tags.length - 1];
      if (last && same(last.p, l.p)) { last.names.push(l.name); if (l.key) last.col = l.col; } else tags.push({ p: l.p, y: Y(l.p), names: [l.name], col: l.col, alpha: l.alpha || 1 }); });
    off.sort((p, q) => q.p - p.p).forEach(o => { const up = o.p > sn.px, list = up ? upT : dnT, last = list[list.length - 1];
      if (last && same(last.p, o.p)) last.names.push(o.name); else list.push({ p: o.p, names: [o.name], col: o.col, alpha: .72, off: up ? '↑' : '↓' }); });
    upT.forEach((g, i) => { g.y = -1e5 + i; }); dnT.forEach((g, i) => { g.y = 1e5 + i; });
    const all = tags.concat(upT, dnT), room = pR - 12;
    all.forEach(g => { const nm = g.names.slice();                             // too long for the margin: without its price, then without its first names
      for (;;) { const head = nm.join('·') + (g.off || ''); g.text = slim ? head : head + ' ' + fmt(g.p); if (x.measureText(g.text).width <= room) break;
        if (!slim && x.measureText(head).width <= room) { g.text = head; break; } if (nm.length < 2) break; nm.shift(); } });
    all.push({ y: Y(sn.px), text: fmt(sn.px), pin: true, h: 16 });
    W.axis(all, pT + 5, pT + prh + 1).forEach(g => {
      if (g.pin) { x.fillStyle = C.fg; rr(x, R + 4, g.ty - 8, Math.min(pR - 6, x.measureText(g.text).width + 9), 16, 4); x.fill(); x.fillStyle = C.panel; x.fillText(g.text, R + 8, g.ty + .5); return; }
      x.globalAlpha = g.alpha; if (!g.off && Math.abs(g.ty - g.y) > 2) { x.strokeStyle = g.col; x.beginPath(); x.moveTo(R, g.y); x.lineTo(R + 6, g.ty); x.stroke(); }
      x.fillStyle = g.col; x.fillText(g.text, R + 8, g.ty + .5); x.globalAlpha = 1; });
    let hbar = null, hday = '';
    if (hover && hover.x >= pL && hover.x <= R && hover.y >= pT && hover.y <= vBot) { const q = ax.at(hover.x);
      if (q.s == null) hbar = bars[q.j] || null;
      else if (hb) { hbar = hb.map[q.s * (END / tf) + q.j] || null; if (hbar) hday = W.dayLabel(days[q.s]).slice(4) + ' '; } }
    const tx = Math.max(pL + 2, ctl.r + 8), ty = pT > 24 ? Math.round(ctl.b / 2) + 1 : 11;      // the top line starts after the candle-size buttons
    if (hbar) {                                                                // a mouse over the chart: the candle under it and the price at its height
      const cx = Math.round(X((hbar.m0 != null ? hbar.m0 : hbar.j * tf) + tf / 2)) + .5, inPrice = hover.y <= pT + prh, hy = Math.round(hover.y) + .5;
      x.save(); x.strokeStyle = C.muted; x.globalAlpha = .75; x.setLineDash([3, 3]); x.beginPath(); x.moveTo(cx, pT); x.lineTo(cx, vBot); if (inPrice) { x.moveTo(pL, hy); x.lineTo(R, hy); } x.stroke(); x.restore();
      if (inPrice) { const txt = fmt(lo + (1 - (hover.y - pT) / prh) * (hi - lo)); x.fillStyle = bg; rr(x, R + 4, hy - 8.5, Math.min(pR - 6, x.measureText(txt).width + 9), 16, 4); x.fill(); x.strokeStyle = C.muted; x.stroke(); x.fillStyle = C.fg; x.fillText(txt, R + 8, hy); }
      const said = [[hday + hhmm(hbar.j * tf), C.fg], ['O ' + fmt(hbar.o), C.muted], ['H ' + fmt(hbar.h), C.muted], ['L ' + fmt(hbar.l), C.muted], ['C ' + fmt(hbar.c), hbar.c >= hbar.o ? C.bull : C.bear]];
      if (!slim) said.push(['V ' + vol(hbar.v), C.muted]);
      const wide = () => said.reduce((n, q) => n + x.measureText(q[0]).width + 8, -8);
      while (said.length > 2 && tx + wide() > w - 32) said.splice(said.length > 5 ? 5 : 1, 1);      // no room beside the buttons: without the volume, then the open, the high, the low
      let lx = tx; said.forEach(q => { x.fillStyle = q[1]; x.fillText(q[0], lx, ty); lx += x.measureText(q[0]).width + 8; });
    } else {
      // The legend, the note on the earlier sessions and the name of the trade that is drawn. What does not fit beside the
      // buttons goes, the least needed first (W.topFit); the trade's name gives up its price, then its side, before it goes.
      const note = !H ? '' : H.state === 'ok' ? `${ns + 1} sessions` : H.state === 'none' ? (slim ? 'the day only' : 'no earlier session stored') : H.state === 'fail' ? (slim ? 'not loaded' : 'earlier sessions: could not load') : slim ? 'loading…' : 'loading earlier sessions…';
      const mw = t => x.measureText(t).width, side = trade ? (trade.long ? 'BUY' : 'SELL') : '';
      const names = !cur ? [''] : trade ? [`${cur.name} · ${side} ${fmt(trade.entry)}`, `${cur.name} · ${side}`, cur.name] : [`${cur.name} · plan`, cur.name];
      let txt = '', keep = null;
      for (const cand of names) {
        const segs = [{ id: 'vwap', w: mw('— VWAP'), rank: 0 }];
        if (note) segs.push({ id: 'note', w: mw(note), rank: H.state === 'ok' ? 1 : 3 });
        if (cand) segs.push({ id: 'trade', w: mw(cand) + 4, rank: 2 });
        keep = W.topFit(segs, w - 32 - tx); txt = cand;
        if (keep.has('trade')) break;
      }
      let lx = tx;
      if (keep.has('vwap')) { x.fillStyle = C.vwap; x.fillText('— VWAP', lx, ty); lx += mw('— VWAP') + 10; }
      if (keep.has('note')) { x.fillStyle = H.state === 'fail' ? C.amber : C.muted; x.fillText(note, lx, ty); lx += mw(note) + 10; }
      if (keep.has('trade')) { const tw = mw(txt); x.fillStyle = trade ? (trade.long ? C.bull : C.bear) : C.amber; x.fillText(txt, Math.max(lx + 4, R - tw - 2), ty); }
    }
  }

  // ---------- "Open chart": the site's own stock panel at the clock's minute ----------
  const FR = $('fr'); let FW = null, ovTimer = null, chart = null, frLoaded = false, zoomIn = false;
  function frameReady() { try { return !!(FW && FW.eval('typeof S === "object" && S.booted === true && typeof openStockPanel === "function"')); } catch (e) { return false; } }
  function loadFrame() { if (frLoaded) return; frLoaded = true; FR.addEventListener('load', () => { FW = FR.contentWindow; }); FR.src = '/#alarms'; }
  function whenReady(fn, tries) { tries = tries || 0; if (frameReady()) { fn(); return; } if (tries > 150) { $('ovm').textContent = 'the dashboard did not answer; reload the page and try again'; return; } setTimeout(() => whenReady(fn, tries + 1), 200); }
  const atNow = () => hhmm(Math.max(1, Math.min(END, Math.floor(t))));
  const asOf = () => following ? `live · ${DAY}` : `as of ${atNow()} · ${DAY}`;
  function syncPanel() { if (following) FW.goLive(); else FW.enterReplay(DAY, atNow()); }
  function showPanel() {
    const c = chart; $('ovt').textContent = c.symbol; $('ovw').textContent = asOf();
    whenReady(() => { if (chart !== c) return; syncPanel(); FW.openStockPanel(c.ref ? { symbol: c.symbol, ref: c.ref } : { symbol: c.symbol }); $('ovm').textContent = '';
      clearInterval(ovTimer); const t0 = Date.now(); ovTimer = setInterval(() => { let open = true; try { open = !!FW.eval('S.lbA'); } catch (e) { } if (!open && Date.now() - t0 > 900) closeChart(); }, 300); });
  }
  function fitFrame() {
    const box = $('ovf'), w = box.clientWidth, h = box.clientHeight, base = 1180; if (!w) return;
    const slim = w < 980; $('ovn').hidden = !slim; $('ovz').hidden = !slim; $('ovz').textContent = zoomIn ? 'Fit to screen' : 'Zoom in';
    if (!slim) { box.style.overflow = 'hidden'; FR.style.width = '100%'; FR.style.height = '100%'; FR.style.transform = 'none'; return; }
    if (zoomIn) { box.style.overflow = 'auto'; FR.style.width = base + 'px'; FR.style.height = Math.max(h, 820) + 'px'; FR.style.transform = 'none'; }
    else { const sc = w / base; box.style.overflow = 'hidden'; box.scrollTo(0, 0); FR.style.width = base + 'px'; FR.style.height = Math.min(Math.round(h / sc), 900) + 'px'; FR.style.transform = 'scale(' + sc + ')'; }
  }
  function openChart(s) {
    setPlaying(false); const E = D.E[s], k = Math.floor(t); let ref = null;
    if (E) E.rows.forEach(r => { if (r.m <= k && r.col !== 'pdh_brk' && r.col !== 'pdl_brk') ref = r.ref; });
    const n = NODES[s]; if (n && n.cur && n.cur.kind === 'trade' && n.cur.ref) ref = n.cur.ref;
    chart = { symbol: s, ref }; $('ovm').textContent = 'opening the chart from the site…'; $('ov').classList.add('on'); fitFrame(); loadFrame(); showPanel();
  }
  // Closing it reads the saved list again: the full chart's panel has its own "Add to Watchlist" button.
  function closeChart() { clearInterval(ovTimer); ovTimer = null; chart = null; $('ov').classList.remove('on'); try { if (FW && FW.eval('S.lbA')) FW.closeChartBig(); } catch (e) { } dirty = true; reloadList(); }
  $('ovx').addEventListener('click', closeChart);
  $('ovz').addEventListener('click', () => { zoomIn = !zoomIn; fitFrame(); });
  document.querySelectorAll('.ovb [data-d]').forEach(b => b.addEventListener('click', () => { if (!chart) return; setT(Math.max(1, Math.floor(t) + (+b.dataset.d))); setFollowing(t >= LIMIT); dirty = true; quiet = true;
    $('ovw').textContent = asOf(); try { syncPanel(); } catch (e) { } }));

  // ---------- events ----------
  $('play').addEventListener('click', () => { if (!playing && t >= LIMIT) setT(0); setFollowing(false); setPlaying(!playing); });
  $('at').addEventListener('input', e => { setPlaying(false); setT(+e.target.value); setFollowing(t >= LIMIT); });      // dragged to the live edge = live again
  $('at').addEventListener('pointerup', () => $('at').blur());                    // the slider let go: space plays again
  $('goLive').addEventListener('click', () => { const live = DAYS.find(d => d.live);
    if (live && live.day !== DAY) setDay(live.day); else if (D && D.live) { setPlaying(false); setFollowing(true); setT(LIMIT); dirty = true; quiet = true; } });
  $('spd').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; speed = +b.dataset.s; $('spd').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); });
  $('days').addEventListener('click', e => { const b = e.target.closest('.dchip'); if (b && b.dataset.day !== DAY) setDay(b.dataset.day); });
  $('days').addEventListener('change', e => { if (e.target.id === 'older' && e.target.value && e.target.value !== DAY) setDay(e.target.value); });
  $('syncRetry').addEventListener('click', () => { if (QUEUE.length) flush(); else reloadList(); });
  $('chips').addEventListener('click', e => { const c = e.target.closest('.wc'); if (!c) return; if (e.target.closest('[data-rm]')) removeStock(c.dataset.s); else toggleStock(c.dataset.s); });
  $('allOn').addEventListener('click', () => change({ op: 'all', on: true }));
  $('allOff').addEventListener('click', () => change({ op: 'all', on: false }));
  $('openAll').addEventListener('click', () => { const want = shown().map(x => x.s), all = want.length && want.every(s => OPEN.has(s)); want.forEach(s => setOpen(s, !all, true)); save(); dirty = true; quiet = true; $('openAll').textContent = all ? 'open all cards' : 'close all cards'; });
  $('rows').addEventListener('click', e => {
    const st = e.target.closest('.st'); if (!st) return; const s = st.dataset.s;
    if (e.target.closest('.tfs')) { const b = e.target.closest('[data-tf]'); if (b) { setTF(b.dataset.tf); if (e.detail) b.blur(); } return; }      // the candle size, never the full chart
    if (e.target.closest('[data-chart]')) { openChart(s); return; }
    if (e.target.closest('[data-close]')) { setOpen(s, false); return; }
    const tk = e.target.closest('[data-t]'), nd = NODES[s];
    if (tk) { if (nd) { nd.sel = tk.dataset.t; dirty = true; quiet = true; } return; }
    if (e.target.closest('[data-more]')) { if (nd) { nd.more = !nd.more; dirty = true; quiet = true; } return; }
    const so = e.target.closest('.so'); if (so) { setPlaying(false); setT(+so.dataset.m); setFollowing(t >= LIMIT); dirty = true; return; }
    if (e.target.closest('.gr')) setOpen(s, !OPEN.has(s));
  });
  $('rows').addEventListener('keydown', e => { if (e.key !== 'Enter' && e.key !== ' ') return;
    const gr = e.target.closest && e.target.closest('.gr'); if (gr && e.target === gr) { e.preventDefault(); e.stopPropagation(); const s = gr.parentNode.dataset.s; setOpen(s, !OPEN.has(s)); return; }
    if (e.target.classList && e.target.classList.contains('tl1')) { e.preventDefault(); e.stopPropagation(); e.target.click(); } });
  const chartsBtn = $('chartsBtn'), chartsText = () => { chartsBtn.textContent = CHARTS ? 'hide charts' : 'show charts'; chartsBtn.setAttribute('aria-pressed', CHARTS ? 'true' : 'false'); chartsBtn.closest('.gl').classList.toggle('nocharts', !CHARTS); };
  chartsBtn.addEventListener('click', () => { CHARTS = !CHARTS; try { localStorage.setItem('wl.charts', CHARTS ? '1' : '0'); } catch (e) { } chartsText(); dirty = true; quiet = true; });
  chartsText();
  const Q = $('q');
  Q.addEventListener('focus', () => { QH = 0; renderQD(); });
  Q.addEventListener('input', () => { QH = 0; renderQD(); });
  Q.addEventListener('blur', () => { setTimeout(() => { if (document.activeElement !== Q) $('qd').classList.remove('on'); }, 120); });
  Q.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); QH = Math.min(QR.length - 1, QH + 1); renderQD(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); QH = Math.max(0, QH - 1); renderQD(); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(QR[QH]); }
    else if (e.key === 'Escape') { Q.value = ''; Q.blur(); }
    e.stopPropagation();
  });
  $('qd').addEventListener('pointerdown', e => { const it = e.target.closest('.qi'); if (!it) return; e.preventDefault(); pick(it.dataset.s); });
  document.addEventListener('keydown', e => {
    if ($('ov').classList.contains('on')) { if (e.key === 'Escape') closeChart(); return; }
    const tg = e.target; if (tg && tg.closest && tg.closest('button,input,a,[role=button]') && (e.key === ' ' || e.key === 'Enter')) return;
    if (tg && tg.tagName === 'INPUT' && tg.type !== 'range') return;
    if (e.key === ' ') { e.preventDefault(); $('play').click(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); setPlaying(false); setT(Math.floor(t) + (e.shiftKey ? 5 : 1)); setFollowing(t >= LIMIT); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); setPlaying(false); setFollowing(false); setT(Math.ceil(t) - (e.shiftKey ? 5 : 1)); }
  });
  window.addEventListener('resize', () => { TFE++; dirty = true; if ($('ov').classList.contains('on')) fitFrame(); });
  if (window.matchMedia) { const mq = window.matchMedia('(prefers-color-scheme: dark)'); if (mq.addEventListener) mq.addEventListener('change', () => { dirty = true; }); }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { TFE++; dirty = true; });

  // ---------- a session ----------
  const setHTML = (el, html) => { if (el._h !== html) { el._h = html; el.innerHTML = html; } };
  // The words that depend on the session: its label, the record under each column head, the foot.
  function header() {
    $('dayLbl').textContent = `${D.label} ${D.day.slice(0, 4)} · ${D.live ? (STALE ? `live session · no new candle since ${STALE}` : 'live session') : 'replay of the real session'}${D.pending ? ' · still being prepared' : ''}`;
    $('dayLbl').title = D.pending ? 'Alarms, results and patterns of this session are being stored; the page fills in as they arrive.' : '';
    const rec = key => (D.cols[key] && D.cols[key].rec) || '';
    const brief = s => { const p = String(s || '').split(' · '); return p.length >= 3 ? p[0] + ' · ' + p[p.length - 1] : s; }, hit = s => (String(s || '').match(/^(\d+) % hit/) || [])[1];
    const il = hit(rec('io_long')), is = hit(rec('io_short'));
    const sub = { pdh: rec('pdh_brk'), pdl: rec('pdl_brk'), pdhf: brief(rec('pdh_fade')), pdlf: brief(rec('pdl_fade')), io: il && is ? `long ${il} % · short ${is} % hit` : brief(rec('io_long')), pat: rec('pat'), um: 'against its 20-session average' };
    setHTML($('gh'), '<div><b>Stock</b><span>price · change today</span></div>' + W.COLS.map(c => `<div><b>${c[1]}</b><span title="${esc(sub[c[0]] || '')}">${esc(sub[c[0]] || '')}</span></div>`).join(''));
    setHTML($('foot'), `Odds, records and usual moves are replays of each stock's own past sessions: a read of your stored data, not a forecast and not investment advice. Sizes use your Trades settings (max loss ₹${fmt(D.settings.max_loss || 0, 0)} a trade). ${D.live ? 'A running session shows closed one-minute candles, read every 15 seconds. ' : ''}Nothing here places an order.`);
  }
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Open a session: a running one is followed live, a stored one replays from 09:15.
  async function setDay(day) {
    const seq = ++loadSeq; setPlaying(false); if ($('ov').classList.contains('on')) closeChart();
    DAY = day; renderDays(); $('dayLbl').textContent = `${W.dayLabel(day, true)} · loading…`;
    let b; try { b = await api(dayURL(day, LIST.map(x => x.s).slice(0, W.LIST_MAX))); }
    catch (e) {
      if (seq !== loadSeq) return;
      $('dayLbl').textContent = `could not load ${W.dayLabel(day, true)} (${e.message})`;
      if (D) { DAY = D.day; renderDays(); setTimeout(() => { if (seq === loadSeq) header(); }, 6000); }                   // the session on the page stays
      else if (e.status === 400) $('rows').innerHTML = '<div class="empty">This session cannot be shown. Pick another one above.</div>';      // asking again would get the same answer
      else { $('rows').innerHTML = '<div class="empty">The session could not be loaded. Trying again in a few seconds.</div>'; setTimeout(() => { if (seq === loadSeq) setDay(day); }, 10000); }
      return;
    }
    if (seq !== loadSeq) return;
    const d = blank(day); dayFacts(d, b); dayStocks(d, b);
    D = d; LIMIT = W.edge(d); waits = 0; fails = 0; STALE = null; Object.keys(NODES).forEach(s => NODES[s].st.remove()); NODES = {};
    WANT.clear(); Object.keys(HIST).forEach(key => { if (key.slice(0, 10) !== d.day) delete HIST[key]; });
    header(); chipFacts(d, b); renderChips(); renderRows(); renderEvs();
    if (d.live) { setFollowing(true); setT(LIMIT); }
    else { setFollowing(false); setT(reduce ? LIMIT : 0); if (!reduce) setTimeout(() => { if (D === d && !following) setPlaying(true); }, 600); }
    dirty = true; quiet = true; paintedT = -99; noteRev(b.list_rev);
  }
  // A running session is read again every 15 seconds: new minutes, new alarms, the size and the odds of a fresh alarm,
  // results. So is a stored session that is still being prepared, for 20 minutes at most. What is on the page stays where
  // it is: the clock, the open cards, the picked ticket.
  async function refresh() {
    const d = D; if (!d || document.hidden || refreshing || !(d.live || (d.pending && waits < WAITS))) return;
    refreshing = true; const seq = loadSeq;
    try {
      const b = await api(dayURL(d.day, pollSet())); if (D !== d || seq !== loadSeq) return;
      const wasLive = d.live, keep = pollSet(); if (d.pending) waits++; fails = 0;
      dayFacts(d, b); dayStocks(d, b);
      if (wasLive) Object.keys(d.S).forEach(s => { if (!keep.includes(s)) { delete d.S[s]; delete d.E[s]; delete d.prev[s]; delete d.hist[s]; } });      // no longer read: its bars would go stale
      LIMIT = W.edge(d); header(); chipFacts(d, b); afterData(); setT(following ? LIMIT : t);
      if (wasLive && !d.live) { setFollowing(false); loadDays().catch(() => { }); }           // the session has closed
      noteRev(b.list_rev);
    } catch (e) { if (D === d) fails++; }                 // what is on the page stays; the next read tries again; two in a row and the chip says Stale
    finally { refreshing = false; freshness(); }
  }
  setInterval(refresh, POLL);
  setInterval(freshness, 5000);
  document.addEventListener('visibilitychange', () => { if (document.hidden) return; refresh(); if (!(D && D.live)) reloadList(); });
  // Changes the server has not taken yet go again; so does a stock whose data did not arrive.
  setInterval(() => {
    if (document.hidden) return;
    if (QUEUE.length) flush(); else if (LOCAL) reloadList();
    if (D && LIST.some(x => rowState(x.s) === 'wait')) renderRows();
    if (WANT.size) loadHist();
  }, 20000);
  // Opened before the bell: once the session has candles its chip appears, and a page nobody has touched moves to it.
  let touched = false;
  ['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, () => { touched = true; }, { capture: true }));
  const marketHours = () => { const n = new Date(Date.now() + 19800000), m = n.getUTCHours() * 60 + n.getUTCMinutes(), wd = n.getUTCDay(); return wd >= 1 && wd <= 5 && m >= 540 && m <= 940; };
  setInterval(async () => {
    if (document.hidden || (D && D.live) || DAYS.some(d => d.live) || !marketHours()) return;
    try { await loadDays(); } catch (e) { return; }
    const live = DAYS.find(d => d.live); if (live && !touched) setDay(live.day);
  }, 60000);

  { const on = document.querySelector('.nav a.on'), nav = document.querySelector('.nav'); if (on && nav && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = on.offsetLeft - nav.clientWidth + on.offsetWidth + 8; }
  $('ticks').innerHTML = ['10:00', '11:00', '12:00', '13:00', '14:00', '15:00'].map(x => `<span style="left:${W.mins(x) / END * 100}%">${x}</span>`).join('');
  // The saved list and the stored sessions are asked for together; the saved stocks show as soon as the list is here.
  const listed = loadList().then(() => { renderChips(); renderRows(); });
  (async function start() {
    let r; try { r = await api('/api/days'); }
    catch (e) { $('dayLbl').textContent = `could not load the sessions (${e.message}) · trying again`; setTimeout(start, 10000); return; }
    ALL = r.days || []; DAYS = ALL.slice(0, N_CHIPS).map(x => ({ day: x, label: W.dayLabel(x), live: false, alarms: null, patterns: null }));
    await listed;
    const want = new URLSearchParams(location.search).get('day'), first = want && ALL.includes(want) ? want : ALL[0];          // ?day= opens a stored session, nothing else
    if (!first) { renderDays(); $('dayLbl').textContent = 'no session is stored yet'; return; }
    loadDays().catch(() => { });
    await setDay(first);
  })();
  requestAnimationFrame(frame);
})();
