// Stats view (gaming analytics from recorded sessions) and the sidebar "Now playing" widget.
(function () {
  const SVGNS = 'http://www.w3.org/2000/svg';
  const PERIODS = [
    { id: '7d', label: '7 days', days: 7 },
    { id: '30d', label: '30 days', days: 30 },
    { id: '90d', label: '90 days', days: 90 },
    { id: '12m', label: '12 months', months: 12 },
    { id: 'all', label: 'All time', all: true },
  ];
  // Top games in fixed order: accent first, then a CVD-checked categorical set; the rest fold into Other.
  const SERIES = ['var(--accent)', '#338ced', '#00a888', '#d28e05', '#e24d8b'];
  const OTHER_COLOR = 'var(--text-4)';
  const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const DOW_ORDER = [1, 2, 3, 4, 5, 6, 0];
  const LEN_BUCKETS = [
    { label: 'Under 15 min', max: 15 },
    { label: '15-30 min', max: 30 },
    { label: '30-60 min', max: 60 },
    { label: '1-2 h', max: 120 },
    { label: '2-4 h', max: 240 },
    { label: '4 h+', max: Infinity },
  ];

  let period = '30d';
  let activity = null;
  let renderSeq = 0;
  let chartObserver = null;
  const hiddenSeries = new Set();
  let ctx = null;

  const host = $('#statsView');
  const svg = (tag, attrs) => {
    const n = document.createElementNS(SVGNS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  };
  const gameById = (id) => state.games.find((g) => g.id === id);
  const gameName = (id) => gameById(id)?.name || 'Removed game';

  // "1 h 12 min", "45 min", "120 h".
  function fmtMin(min) {
    if (min > 0 && min < 1) return '< 1 min';
    min = Math.round(min);
    if (min < 1) return '0 min';
    if (min < 60) return `${min} min`;
    const h = Math.floor(min / 60);
    const m = min % 60;
    if (h >= 100 || !m) return `${h.toLocaleString()} h`;
    return `${h} h ${m} min`;
  }
  const fmtHour = (h) => (h === 0 ? '12 am' : h < 12 ? `${h} am` : h === 12 ? '12 pm' : `${h - 12} pm`);
  const fmtTime = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const fmtDay = (ms) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const dayStart = (ms) => new Date(ms).setHours(0, 0, 0, 0);
  const addDays = (ms, n) => { const d = new Date(ms); d.setDate(d.getDate() + n); return d.getTime(); };
  const monthStart = (ms) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), 1).getTime(); };
  const addMonths = (ms, n) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth() + n, 1).getTime(); };
  const weekStart = (ms) => { const d = dayStart(ms); return addDays(d, -((new Date(d).getDay() + 6) % 7)); };
  const overlap = (s, e, a, b) => Math.max(0, Math.min(e, b) - Math.max(s, a)) / 60000;

  // Sessions with the running ones appended as open sessions ending now.
  function allSessions() {
    const now = Date.now();
    const list = (activity?.sessions || []).filter((x) => x[2] > x[1] && !state.hidden.has(x[0])).map(([id, s, e]) => [id, s, e]);
    for (const id of state.running) {
      if (state.hidden.has(id)) continue;
      const since = state.runningSince.get(id);
      if (since && since < now) list.push([id, since, now]);
    }
    return list.sort((a, b) => a[1] - b[1]);
  }

  // Bucket edges for a period plus the equal-length previous range (none for All time).
  function range(p, sessions) {
    const now = Date.now();
    const edges = [];
    if (p.all) {
      const first = sessions.length ? sessions[0][1] : now;
      if (now - first > 120 * 86400000) {
        const m0 = monthStart(first);
        for (let t = m0; t <= now; t = addMonths(t, 1)) edges.push(t);
        edges.push(addMonths(edges[edges.length - 1], 1));
        return { edges, prevStart: null, monthly: true };
      }
      const d0 = addDays(dayStart(Math.min(first, now)), 0);
      for (let t = d0; t <= now; t = addDays(t, 1)) edges.push(t);
      edges.push(addDays(edges[edges.length - 1], 1));
      return { edges, prevStart: null, monthly: false };
    }
    if (p.months) {
      const first = addMonths(monthStart(now), -(p.months - 1));
      for (let i = 0; i <= p.months; i++) edges.push(addMonths(first, i));
      return { edges, prevStart: addMonths(first, -p.months), monthly: true };
    }
    const first = addDays(dayStart(now), -(p.days - 1));
    for (let i = 0; i <= p.days; i++) edges.push(addDays(first, i));
    return { edges, prevStart: addDays(first, -p.days), monthly: false };
  }

  // Per-day minutes, per-game minutes and session starts between start and end.
  function dayMap(sessions, start, end) {
    const days = new Map();
    const get = (d) => { let x = days.get(d); if (!x) { x = { start: d, min: 0, games: new Map(), starts: 0 }; days.set(d, x); } return x; };
    for (const [id, s, e] of sessions) {
      if (e <= start || s >= end) continue;
      if (s >= start) get(dayStart(s)).starts++;
      for (let d = dayStart(Math.max(s, start)); d < Math.min(e, end); d = addDays(d, 1)) {
        const m = overlap(s, e, d, addDays(d, 1));
        if (m <= 0) continue;
        const x = get(d);
        x.min += m;
        x.games.set(id, (x.games.get(id) || 0) + m);
      }
    }
    return days;
  }

  function streaks(dayKeys, today) {
    const set = new Set(dayKeys);
    let longest = 0, run = 0, prev = null;
    for (const d of [...set].sort((a, b) => a - b)) {
      run = prev != null && addDays(prev, 1) === d ? run + 1 : 1;
      longest = Math.max(longest, run);
      prev = d;
    }
    let current = 0;
    let d = set.has(today) ? today : addDays(today, -1);
    while (set.has(d)) { current++; d = addDays(d, -1); }
    return { longest, current };
  }

  function summarize(sessions, start, end) {
    const games = new Map();
    let total = 0, count = 0, longest = 0;
    for (const [id, s, e] of sessions) {
      const m = overlap(s, e, start, end);
      if (m <= 0) continue;
      total += m;
      count++;
      longest = Math.max(longest, (e - s) / 60000);
      const g = games.get(id) || { id, min: 0, sessions: 0, first: s, last: e };
      g.min += m;
      g.sessions++;
      g.first = Math.min(g.first, s);
      g.last = Math.max(g.last, e);
      games.set(id, g);
    }
    const days = dayMap(sessions, start, end);
    const active = [...days.values()].filter((d) => d.min >= 1);
    let peak = null;
    for (const d of active) if (!peak || d.min > peak.min) peak = d;
    const st = streaks(active.map((d) => d.start), dayStart(Math.min(Date.now(), end - 1)));
    return {
      total, count, longest, games, days, peak,
      activeDays: active.length,
      avgSession: count ? total / count : 0,
      dailyAvg: active.length ? total / active.length : 0,
      streak: st,
    };
  }

  // ---------- view ----------
  // Activity is refetched at most once a minute or when the running set changes; draw() skips
  // the rebuild when nothing it depends on changed, so re-renders don't reset the scroll position.
  let activityAt = 0;
  let activityRunKey = '';
  let lastSig = null;
  let shown = false;
  let resetScroll = false;
  const runKey = () => [...state.running].sort().join(',');

  async function render() {
    if (!shown) { shown = true; resetScroll = true; }
    const rk = runKey();
    if (activity && Date.now() - activityAt < 60000 && rk === activityRunKey) { draw(); return; }
    const seq = ++renderSeq;
    try {
      activity = await lp.getActivity();
    } catch (err) {
      console.error(err);
      if (!activity) activity = { sessions: [], since: null };
      toast('Could not load play activity', true);
    }
    if (seq !== renderSeq) return;
    activityAt = Date.now();
    activityRunKey = rk;
    draw();
  }

  function signature() {
    const running = [...state.running].filter((id) => !state.hidden.has(id));
    return [period, activityAt, state.games.length, [...state.hidden].sort().join(','),
      running.sort().join(','), running.length ? Math.floor(Date.now() / 60000) : 0,
      new Date().toDateString()].join('|');
  }

  // Leaving the view closes the drawer and tooltip; render()/onRunning only run while visible.
  new MutationObserver(() => {
    if (!host.hidden) return;
    shown = false;
    closeDrill();
    hideTip();
  }).observe(host, { attributes: true, attributeFilter: ['hidden'] });

  function sectionPanel(title, extra, cls) {
    const panel = el('section', 'panel st-panel' + (cls ? ' ' + cls : ''));
    const h = el('div', 'st-panel-head');
    h.append(el('h2', 'section-title', title));
    if (extra) h.append(typeof extra === 'string' ? el('span', 'st-panel-sub', extra) : extra);
    panel.append(h);
    return panel;
  }

  function draw(force) {
    const sig = signature();
    const oldScroll = host.querySelector('.view-scroll');
    if (!force && sig === lastSig && oldScroll) {
      if (resetScroll) { oldScroll.scrollTop = 0; resetScroll = false; }
      return;
    }
    lastSig = sig;
    const keepTop = resetScroll || !oldScroll ? 0 : oldScroll.scrollTop;
    resetScroll = false;
    chartObserver?.disconnect();
    hideTip();
    const p = PERIODS.find((x) => x.id === period);
    const sessions = allSessions();
    const r = range(p, sessions);
    const start = r.edges[0];
    const end = r.edges[r.edges.length - 1];
    const nDays = Math.max(1, Math.round((Math.min(end, addDays(dayStart(Date.now()), 1)) - start) / 86400000));
    const cur = summarize(sessions, start, end);
    const prev = r.prevStart != null ? summarize(sessions, r.prevStart, start) : null;
    const inPeriod = sessions.filter(([, s, e]) => e > start && s < end);
    ctx = { p, sessions, inPeriod, r, start, end, nDays, cur, prev };

    const since = activity?.since || (sessions.length ? sessions[0][1] : null);
    const head = el('header', 'view-head');
    const title = el('div', 'view-title');
    title.append(el('h1', null, 'Stats'),
      el('p', null, since ? `Tracking since ${fmtDate(since)}` : 'Activity is recorded while Launchpad runs'));
    const tools = el('div', 'view-tools');
    const seg = el('div', 'segmented');
    for (const x of PERIODS) {
      const btn = el('button', x.id === period ? 'active' : null, x.label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(x.id === period));
      btn.onclick = () => { if (period !== x.id) { period = x.id; draw(); } };
      seg.append(btn);
    }
    const exp = el('button', 'btn secondary small');
    exp.type = 'button';
    exp.append(icon('download', 14), el('span', null, 'Export CSV'));
    exp.disabled = !inPeriod.length;
    exp.onclick = exportCsv;
    tools.append(seg, exp);
    head.append(title, tools);

    const scroll = el('div', 'view-scroll st-scroll');
    const periodWord = p.all ? 'all time' : `the last ${p.label}`;

    if (!sessions.length) {
      const empty = el('div', 'panel st-empty');
      empty.append(icon('chart', 28), el('h2', null, 'No sessions yet'),
        el('p', null, 'Sessions are recorded while Launchpad is running.'));
      scroll.append(empty);
    } else {
      scroll.append(kpis());
      scroll.append(chartPanel(periodWord));
      if (cur.count) {
        const a = el('div', 'st-grid2');
        a.append(punchcard(), topGames());
        scroll.append(a);
        const b = el('div', 'st-grid2');
        b.append(lengths(), heatmap(sessions));
        scroll.append(b);
      }
      scroll.append(records(sessions));
      if (cur.count) scroll.append(sessionLog());
    }
    const value = el('section', 'st-value');
    scroll.append(value);
    try { window.StatsValue?.render(value, { sessions, period: { start, end, days: nDays }, games: state.games.filter((g) => !state.hidden.has(g.id)) }); } catch (err) { console.error(err); }
    const lib = el('section', 'st-library');
    scroll.append(lib);
    if (window.StatsLibrary) {
      try {
        window.StatsLibrary.render(lib, { sessions, period: { start, end, days: nDays }, games: state.games.filter((g) => !state.hidden.has(g.id)) });
      } catch (err) { console.error(err); lib.replaceChildren(allTime()); }
    } else lib.append(allTime());
    host.replaceChildren(head, scroll);
    scroll.scrollTop = keepTop;
  }

  // ---------- KPI tiles ----------
  function kpis() {
    const { cur, prev, nDays, p } = ctx;
    const wrap = el('div', 'st-kpis');
    const vsWord = prev ? `vs previous ${p.label}` : '';
    const tile = (label, value, delta, sub) => {
      const t = el('div', 'st-kpi');
      t.append(el('div', 'st-kpi-label', label), el('div', 'st-kpi-value', value));
      const d = delta || { text: sub || '' };
      t.append(el('div', 'st-kpi-delta' + (d.cls ? ' ' + d.cls : ''), d.text || ' '));
      wrap.append(t);
    };
    const pct = (a, b) => {
      if (!prev) return null;
      if (!b && !a) return { text: `No change ${vsWord}` };
      if (!b) return { text: `None in previous ${p.label}` };
      const v = Math.round(((a - b) / b) * 100);
      if (!v) return { text: `No change ${vsWord}` };
      return { text: `${v > 0 ? '+' : ''}${v}% ${vsWord}`, cls: v > 0 ? 'up' : 'down' };
    };
    const diff = (a, b, fmt) => {
      if (!prev) return null;
      const v = a - b;
      if (Math.round(v) === 0) return { text: `No change ${vsWord}` };
      return { text: `${v > 0 ? '+' : '-'}${fmt(Math.abs(v))} ${vsWord}`, cls: v > 0 ? 'up' : 'down' };
    };
    const n = (x) => Math.round(x).toLocaleString();
    tile('Play time', fmtMin(cur.total), pct(cur.total, prev?.total));
    tile('Sessions', n(cur.count), diff(cur.count, prev?.count, n));
    tile('Games played', n(cur.games.size), diff(cur.games.size, prev?.games.size, n));
    tile('Active days', `${cur.activeDays} of ${nDays}`, diff(cur.activeDays, prev?.activeDays, n));
    tile('Avg session', cur.count ? fmtMin(cur.avgSession) : '-', diff(cur.avgSession, prev?.avgSession, fmtMin));
    tile('Daily average', cur.activeDays ? fmtMin(cur.dailyAvg) : '-', diff(cur.dailyAvg, prev?.dailyAvg, fmtMin), 'Per active day');
    tile('Streak', plural(cur.streak.current, 'day'), null, `Best this period: ${plural(cur.streak.longest, 'day')}`);
    tile('Peak day', cur.peak ? fmtMin(cur.peak.min) : '-', null, cur.peak ? fmtDay(cur.peak.start) : 'No activity');
    return wrap;
  }

  // ---------- tooltip ----------
  let tipEl = null;
  function tip(target, lines) {
    if (!tipEl) { tipEl = el('div', 'st-tip'); document.body.append(tipEl); }
    tipEl.replaceChildren(...lines.map((l, i) => {
      if (Array.isArray(l)) {
        const row = el('div', 'st-tip-row');
        const sw = el('i');
        sw.style.background = l[0];
        row.append(sw, el('span', null, l[1]), el('b', null, l[2]));
        return row;
      }
      return el('div', i === 0 ? 'st-tip-title' : null, l);
    }));
    tipEl.classList.add('show');
    const r = target.getBoundingClientRect();
    const tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
    const x = Math.max(8, Math.min(window.innerWidth - tw - 8, r.left + r.width / 2 - tw / 2));
    let y = r.top - th - 8;
    if (y < 8) y = r.bottom + 8;
    tipEl.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
  function hideTip() { tipEl?.classList.remove('show'); }
  function hover(node, linesFn) {
    node.addEventListener('mouseenter', () => { node.classList.add('on'); tip(node, linesFn()); });
    node.addEventListener('mouseleave', () => { node.classList.remove('on'); hideTip(); });
  }

  // ---------- stacked play time chart ----------
  function chartPanel(periodWord) {
    const { cur, r, inPeriod } = ctx;
    const top = [...cur.games.values()].sort((a, b) => b.min - a.min).slice(0, SERIES.length).map((g) => g.id);
    const series = top.map((id, i) => ({ key: id, name: gameName(id), color: SERIES[i] }));
    if (cur.games.size > top.length) series.push({ key: 'other', name: 'Other', color: OTHER_COLOR });
    for (const k of [...hiddenSeries]) if (!series.some((s) => s.key === k)) hiddenSeries.delete(k);

    const legend = el('div', 'st-legend');
    const panel = sectionPanel(r.monthly ? 'Play time per month' : 'Play time per day', legend);
    const area = el('div', 'st-chart');
    panel.append(area);
    if (!cur.total) {
      area.append(el('p', 'st-note', `Nothing played in ${periodWord}.`));
      return panel;
    }
    const data = [];
    for (let i = 0; i < r.edges.length - 1; i++) {
      const a = r.edges[i], b = r.edges[i + 1];
      const per = new Map();
      for (const [id, s, e] of inPeriod) {
        const m = overlap(s, e, a, b);
        if (m <= 0) continue;
        const k = top.includes(id) ? id : 'other';
        per.set(k, (per.get(k) || 0) + m);
      }
      data.push({ start: a, per });
    }
    const paint = () => { delete area.dataset.w; drawBars(area, data, series, r.monthly); };
    if (series.length > 1) {
      for (const s of series) {
        const b = el('button', 'st-legend-item' + (hiddenSeries.has(s.key) ? ' off' : ''));
        b.type = 'button';
        b.setAttribute('aria-pressed', String(!hiddenSeries.has(s.key)));
        const sw = el('i');
        sw.style.background = s.color;
        b.append(sw, el('span', null, s.name));
        b.onclick = () => {
          if (hiddenSeries.has(s.key)) hiddenSeries.delete(s.key);
          else if (series.filter((x) => !hiddenSeries.has(x.key)).length > 1) hiddenSeries.add(s.key);
          b.classList.toggle('off', hiddenSeries.has(s.key));
          b.setAttribute('aria-pressed', String(!hiddenSeries.has(s.key)));
          paint();
        };
        legend.append(b);
      }
    }
    chartObserver = new ResizeObserver(() => drawBars(area, data, series, r.monthly));
    chartObserver.observe(area);
    return panel;
  }

  function niceStep(maxH) {
    const steps = [0.25, 0.5, 1, 2, 3, 4, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];
    return steps.find((s) => maxH / s <= 4) || 2000;
  }
  const hLabel = (h) => (!h ? '0' : h < 1 ? `${Math.round(h * 60)} m` : `${h} h`);

  function drawBars(area, data, series, monthly) {
    const W = Math.max(280, area.clientWidth);
    if (area.dataset.w === String(W)) return;
    area.dataset.w = String(W);
    const visible = series.filter((s) => !hiddenSeries.has(s.key));
    const totals = data.map((d) => visible.reduce((t, s) => t + (d.per.get(s.key) || 0), 0));
    const H = 240, L = 40, R = 4, T = 8, B = 24;
    const maxH = Math.max(...totals) / 60;
    const step = niceStep(maxH || 1);
    const top = Math.max(step, Math.ceil(maxH / step - 1e-9) * step);
    const plotH = H - T - B;
    const base = T + plotH;
    const y = (hrs) => base - (hrs / top) * plotH;
    const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'st-bars', role: 'img', 'aria-label': 'Play time chart' });
    for (let v = 0; v <= top + 1e-9; v += step) {
      const yy = Math.round(y(v)) + 0.5;
      root.append(svg('line', { x1: L, x2: W - R, y1: yy, y2: yy, class: v === 0 ? 'st-axis' : 'st-grid' }));
      const t = svg('text', { x: L - 8, y: yy + 4, 'text-anchor': 'end', class: 'st-tick' });
      t.textContent = hLabel(Math.round(v * 100) / 100);
      root.append(t);
    }
    const n = data.length;
    const slot = (W - L - R) / n;
    const bw = Math.max(2, Math.min(36, slot - Math.max(1, slot * 0.3)));
    const labelEvery = Math.max(1, Math.ceil(n / Math.max(4, Math.floor((W - L) / 64))));
    data.forEach((d, i) => {
      const cx = L + slot * i + slot / 2;
      const x0 = cx - bw / 2, x1 = cx + bw / 2;
      let acc = 0;
      const segs = visible.map((s) => ({ s, m: d.per.get(s.key) || 0 })).filter((x) => x.m > 0);
      segs.forEach((x, k) => {
        const yb = y(acc / 60);
        acc += x.m;
        const yt = y(acc / 60);
        const gap = k > 0 ? 2 : 0;
        const h = Math.max(1, yb - yt - gap);
        const y0 = yb - gap - h;
        const style = `fill:${x.s.color}`;
        if (k === segs.length - 1) {
          const rr = Math.min(4, bw / 2, h);
          const yB = y0 + h;
          root.append(svg('path', { class: 'st-bar', style, d: `M${x0},${yB} V${y0 + rr} Q${x0},${y0} ${x0 + rr},${y0} H${x1 - rr} Q${x1},${y0} ${x1},${y0 + rr} V${yB} Z` }));
        } else {
          root.append(svg('rect', { class: 'st-bar', style, x: x0, y: y0, width: bw, height: h }));
        }
      });
      if ((n - 1 - i) % labelEvery === 0) {
        const t = svg('text', { x: cx, y: H - 6, 'text-anchor': 'middle', class: 'st-tick' });
        const dt = new Date(d.start);
        t.textContent = monthly ? dt.toLocaleDateString(undefined, n > 12 ? { month: 'short', year: '2-digit' } : { month: 'short' })
          : n <= 7 ? dt.toLocaleDateString(undefined, { weekday: 'short' })
          : dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        root.append(t);
      }
      const hit = svg('rect', { x: L + slot * i, y: T, width: slot, height: plotH, class: 'st-hit' });
      hover(hit, () => {
        const dt = new Date(d.start);
        const when = monthly ? dt.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
          : dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
        if (!totals[i]) return [when, 'No play time'];
        const lines = [when, `${fmtMin(totals[i])} total`];
        for (const s of visible) { const m = d.per.get(s.key); if (m) lines.push([s.color, s.name, fmtMin(m)]); }
        return lines;
      });
      root.append(hit);
    });
    area.replaceChildren(root);
  }

  // ---------- when you play ----------
  function punchcard() {
    const { inPeriod, start, end } = ctx;
    const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
    const byHour = new Array(24).fill(0);
    const byDow = new Array(7).fill(0);
    for (const [, s0, e0] of inPeriod) {
      const s = Math.max(s0, start), e = Math.min(e0, end);
      for (let t = s; t < e;) {
        const d = new Date(t);
        const next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime();
        const m = (Math.min(next, e) - t) / 60000;
        grid[d.getDay()][d.getHours()] += m;
        byHour[d.getHours()] += m;
        byDow[d.getDay()] += m;
        t = next;
      }
    }
    const max = Math.max(...grid.flat());
    const bestDow = byDow.indexOf(Math.max(...byDow));
    const bestHour = byHour.indexOf(Math.max(...byHour));
    const panel = sectionPanel('When you play');
    panel.append(el('p', 'st-headline', `Most active on ${DOW[bestDow]}s around ${bestHour === 0 ? 'midnight' : bestHour === 12 ? 'noon' : fmtHour(bestHour)}.`));

    const wrap = el('div', 'st-punch-wrap');
    const card = el('div', 'st-punch');
    card.append(el('span'));
    for (let h = 0; h < 24; h++) card.append(el('span', 'st-punch-h', h % 6 === 0 ? fmtHour(h) : ''));
    for (const dw of DOW_ORDER) {
      card.append(el('span', 'st-punch-d', DOW[dw].slice(0, 3)));
      for (let h = 0; h < 24; h++) {
        const m = grid[dw][h];
        const c = el('i', 'st-punch-c');
        if (m > 0) c.style.setProperty('--a', (0.15 + 0.85 * (m / max)).toFixed(2));
        hover(c, () => [`${DOW[dw]}s, ${fmtHour(h)}`, m ? fmtMin(m) : 'No play time']);
        card.append(c);
      }
    }
    card.append(el('span'));
    const hmax = Math.max(...byHour);
    for (let h = 0; h < 24; h++) {
      const b = el('span', 'st-hour-bar' + (h === bestHour ? ' best' : ''));
      const fill = el('i');
      fill.style.height = `${hmax ? Math.max(4, (byHour[h] / hmax) * 100) : 0}%`;
      b.append(fill);
      hover(b, () => [fmtHour(h), fmtMin(byHour[h])]);
      card.append(b);
    }
    const dows = el('div', 'st-dow');
    const dmax = Math.max(...byDow);
    for (const dw of DOW_ORDER) {
      const row = el('div', 'st-dow-row' + (dw === bestDow ? ' best' : ''));
      const bar = el('div', 'st-dow-bar');
      const fill = el('i');
      fill.style.width = `${dmax ? Math.max(2, (byDow[dw] / dmax) * 100) : 0}%`;
      bar.append(fill);
      row.append(el('span', 'st-dow-name', DOW[dw].slice(0, 3)), bar, el('span', 'st-dow-val', fmtMin(byDow[dw])));
      dows.append(row);
    }
    wrap.append(card, dows);
    panel.append(wrap);
    return panel;
  }

  // ---------- session lengths ----------
  function lengths() {
    const { inPeriod, start } = ctx;
    const counts = LEN_BUCKETS.map(() => 0);
    const list = inPeriod.filter(([, s]) => s >= start);
    for (const [, s, e] of list) {
      const m = (e - s) / 60000;
      counts[LEN_BUCKETS.findIndex((b) => m < b.max)]++;
    }
    const total = list.length || 1;
    const max = Math.max(...counts, 1);
    const panel = sectionPanel('Session length', `${plural(list.length, 'session')} started in period`);
    const rows = el('div', 'st-hist');
    LEN_BUCKETS.forEach((b, i) => {
      const row = el('div', 'st-hist-row');
      const bar = el('div', 'st-hist-bar');
      const fill = el('i');
      fill.style.width = `${counts[i] ? Math.max(2, (counts[i] / max) * 100) : 0}%`;
      bar.append(fill);
      row.append(el('span', 'st-hist-label', b.label), bar,
        el('span', 'st-hist-n', counts[i].toLocaleString()), el('span', 'st-hist-pct', `${Math.round((counts[i] / total) * 100)}%`));
      rows.append(row);
    });
    panel.append(rows);
    return panel;
  }

  // ---------- heatmap ----------
  function heatmap(sessions) {
    const panel = sectionPanel('Activity, last 26 weeks', null, 'st-heat-panel');
    const WEEKS = 26, C = 12, G = 3, L = 28, T = 18;
    const today = dayStart(Date.now());
    const wk = addDays(today, -new Date(today).getDay());
    const first = addDays(wk, -(WEEKS - 1) * 7);
    const map = dayMap(sessions, first, addDays(today, 1));
    const days = [];
    for (let d = first; d <= today; d = addDays(d, 1)) days.push(map.get(d) || { start: d, min: 0, games: new Map() });
    const max = Math.max(0, ...days.map((d) => d.min));
    const W = L + WEEKS * (C + G), H = T + 7 * (C + G);
    const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'st-heat', role: 'img', 'aria-label': 'Daily activity heatmap' });
    ['Mon', 'Wed', 'Fri'].forEach((name, k) => {
      const t = svg('text', { x: 0, y: T + (1 + k * 2) * (C + G) + C - 2, class: 'st-tick' });
      t.textContent = name;
      root.append(t);
    });
    let lastMonth = -1;
    days.forEach((d, i) => {
      const col = Math.floor(i / 7), row = i % 7;
      const x = L + col * (C + G), yy = T + row * (C + G);
      const dt = new Date(d.start);
      if (row === 0 && dt.getMonth() !== lastMonth && col < WEEKS - 1) {
        lastMonth = dt.getMonth();
        const t = svg('text', { x, y: 11, class: 'st-tick' });
        t.textContent = dt.toLocaleDateString(undefined, { month: 'short' });
        root.append(t);
      }
      const level = !d.min || !max ? 0 : Math.min(4, Math.ceil((d.min / max) * 4));
      const cell = svg('rect', { x, y: yy, width: C, height: C, rx: 3, class: `st-cell l${level}` });
      hover(cell, () => {
        const lines = [fmtDay(d.start), d.min ? fmtMin(d.min) : 'No play time'];
        let top = null;
        for (const [id, m] of d.games) if (!top || m > top[1]) top = [id, m];
        if (top) lines.push(`Most played: ${gameName(top[0])}`);
        return lines;
      });
      root.append(cell);
    });
    const wrap = el('div', 'st-heat-wrap');
    wrap.append(root);
    const legend = el('div', 'st-heat-legend');
    legend.append(el('span', null, 'Less'));
    for (let l = 0; l <= 4; l++) legend.append(el('i', `l${l}`));
    legend.append(el('span', null, 'More'));
    panel.append(wrap, legend);
    return panel;
  }

  // ---------- game rows ----------
  function thumb(g) {
    const t = el('div', 'st-thumb');
    const urls = g ? coverUrls(g) : [];
    if (urls.length) t.append(artImg(urls, () => t.classList.add('none')));
    else t.classList.add('none');
    t.style.setProperty('--fh', hue(g?.name || '?'));
    return t;
  }
  function gameRow(g, value, frac, meta, onClick, color) {
    const row = el('button', 'st-row');
    row.type = 'button';
    row.onclick = onClick || (() => window.gamePage?.open(g.id));
    const body = el('div', 'st-row-body');
    const line = el('div', 'st-row-line');
    line.append(el('span', 'st-row-name', g.name), el('span', 'st-row-value', value));
    const bar = el('div', 'st-row-bar');
    const fill = el('i');
    fill.style.width = `${Math.max(1.5, frac * 100)}%`;
    if (color) fill.style.background = color;
    bar.append(fill);
    body.append(line, bar);
    if (meta) body.append(el('div', 'st-row-meta', meta));
    row.append(thumb(g), body);
    return row;
  }

  function topGames() {
    const { cur } = ctx;
    const all = [...cur.games.values()].sort((a, b) => b.min - a.min);
    const list = all.filter((x) => gameById(x.id)).slice(0, 8);
    const panel = sectionPanel('Top games');
    const max = list[0]?.min || 1;
    const rows = el('div', 'st-rows');
    for (const x of list) {
      const rank = all.indexOf(x);
      const share = cur.total ? Math.round((x.min / cur.total) * 100) : 0;
      rows.append(gameRow(gameById(x.id), fmtMin(x.min), x.min / max,
        `${plural(x.sessions, 'session')} · ${share}% of play time`, () => openDrill(x.id), rank < SERIES.length ? SERIES[rank] : OTHER_COLOR));
    }
    panel.append(rows);
    return panel;
  }

  // ---------- records ----------
  function records(sessions) {
    const panel = sectionPanel('All-time records', sessions.length ? `Since ${fmtDate(sessions[0][1])}` : null);
    let longest = null;
    for (const x of sessions) if (!longest || x[2] - x[1] > longest[2] - longest[1]) longest = x;
    const days = dayMap(sessions, -Infinity, Infinity);
    let bigDay = null, busyDay = null;
    const weeks = new Map();
    for (const d of days.values()) {
      if (!bigDay || d.min > bigDay.min) bigDay = d;
      if (!busyDay || d.starts > busyDay.starts) busyDay = d;
      const w = weekStart(d.start);
      weeks.set(w, (weeks.get(w) || 0) + d.min);
    }
    let bigWeek = null;
    for (const [w, m] of weeks) if (!bigWeek || m > bigWeek[1]) bigWeek = [w, m];
    const st = streaks([...days.values()].filter((d) => d.min >= 1).map((d) => d.start), dayStart(Date.now()));
    const first = sessions[0];
    const grid = el('div', 'st-records');
    const rec = (label, value, sub, id) => {
      const t = el(id ? 'button' : 'div', 'st-record');
      if (id) { t.type = 'button'; t.onclick = () => window.gamePage?.open(id); }
      t.append(el('div', 'st-kpi-label', label), el('div', 'st-record-value', value), el('div', 'st-record-sub', sub));
      grid.append(t);
    };
    if (longest) rec('Longest session', fmtMin((longest[2] - longest[1]) / 60000), `${gameName(longest[0])} · ${fmtDate(longest[1])}`, gameById(longest[0]) && longest[0]);
    if (bigDay) rec('Biggest day', fmtMin(bigDay.min), fmtDay(bigDay.start));
    if (bigWeek) rec('Biggest week', fmtMin(bigWeek[1]), `Week of ${fmtDate(bigWeek[0])}`);
    rec('Longest streak', plural(st.longest, 'day'), st.current ? `Current streak ${plural(st.current, 'day')}` : 'No current streak');
    if (busyDay) rec('Most sessions in a day', busyDay.starts.toLocaleString(), fmtDay(busyDay.start));
    if (first) rec('First tracked session', fmtDate(first[1]), gameName(first[0]), gameById(first[0]) && first[0]);
    panel.append(grid);
    return panel;
  }

  // ---------- session log ----------
  function sessionLog() {
    const { inPeriod } = ctx;
    const search = el('input', 'st-search');
    search.type = 'search';
    search.placeholder = 'Filter by game';
    search.setAttribute('aria-label', 'Filter sessions by game');
    const panel = sectionPanel('Recent sessions', search);
    const table = el('table', 'st-table');
    const thead = el('thead');
    const hr = el('tr');
    for (const h of ['Game', 'Date', 'Start', 'Duration']) hr.append(el('th', null, h));
    thead.append(hr);
    const tbody = el('tbody');
    table.append(thead, tbody);
    const note = el('p', 'st-note st-log-note');
    const fill = () => {
      const q = search.value.trim().toLowerCase();
      const list = inPeriod.slice().reverse().filter(([id]) => !q || gameName(id).toLowerCase().includes(q));
      const rows = list.slice(0, 50).map(([id, s, e]) => {
        const tr = el('tr');
        const g = gameById(id);
        const gc = el('td', 'st-td-game');
        const btn = el('button', 'st-link');
        btn.type = 'button';
        btn.append(thumb(g), el('span', null, gameName(id)));
        if (g) btn.onclick = () => openDrill(id);
        gc.append(btn);
        tr.append(gc, el('td', null, fmtDay(s)), el('td', null, fmtTime(s)), el('td', 'st-td-num', fmtMin((e - s) / 60000)));
        return tr;
      });
      tbody.replaceChildren(...rows);
      note.textContent = !list.length ? 'No sessions match.' : list.length > 50 ? `Showing the latest 50 of ${list.length.toLocaleString()}.` : '';
    };
    search.addEventListener('input', fill);
    fill();
    const wrap = el('div', 'st-table-wrap');
    wrap.append(table);
    panel.append(wrap, note);
    return panel;
  }

  // ---------- drill-down drawer ----------
  let drawer = null;
  let releaseDrill = null;
  let drillReturnFocus = null;
  function closeDrill() {
    if (!drawer) return;
    releaseDrill();
    releaseDrill = null;
    drawer.remove();
    drawer = null;
    if (drillReturnFocus?.isConnected) drillReturnFocus.focus();
    drillReturnFocus = null;
  }
  // Owns the keyboard while open: Esc closes, Tab stays inside the drawer.
  function drillKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); closeDrill(); return; }
    if (e.key !== 'Tab') return;
    const items = [...drawer.querySelectorAll('button, input, [href], [tabindex]:not([tabindex="-1"])')].filter((n) => !n.disabled);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    else if (!drawer.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
  }
  function openDrill(id) {
    closeDrill();
    hideTip();
    const g = gameById(id);
    if (!g || !ctx) return;
    const { inPeriod, cur, r } = ctx;
    const mine = inPeriod.filter((x) => x[0] === id);
    const stat = cur.games.get(id) || { min: 0, sessions: 0 };
    const back = el('div', 'st-drawer-back');
    back.onclick = (e) => { if (e.target === back) closeDrill(); };
    const d = el('aside', 'st-drawer');
    d.setAttribute('role', 'dialog');
    d.setAttribute('aria-label', g.name);
    const head = el('div', 'st-drawer-head');
    const t = el('div', 'st-drawer-title');
    t.append(el('h2', null, g.name), el('p', null, ctx.p.all ? 'All time' : `Last ${ctx.p.label}`));
    const x = el('button', 'btn ghost icon');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.append(icon('x', 16));
    x.onclick = closeDrill;
    head.append(thumb(g), t, x);

    const stats = el('div', 'st-drawer-stats');
    const s = (label, v) => { const c = el('div', 'st-mini'); c.append(el('div', 'st-kpi-label', label), el('div', 'st-mini-value', v)); stats.append(c); };
    s('Play time', fmtMin(stat.min));
    s('Sessions', stat.sessions.toLocaleString());
    s('Avg session', stat.sessions ? fmtMin(stat.min / stat.sessions) : '-');
    s('Share of period', cur.total ? `${Math.round((stat.min / cur.total) * 100)}%` : '-');
    const all = ctx.sessions.filter((q) => q[0] === id);
    s('First played', all.length ? fmtDate(all[0][1]) : '-');
    s('Last played', all.length ? timeAgo(all[all.length - 1][2]) : '-');

    // Daily (or monthly) minutes for this game as a sparkline.
    const pts = [];
    for (let i = 0; i < r.edges.length - 1; i++) pts.push(mine.reduce((t2, q) => t2 + overlap(q[1], q[2], r.edges[i], r.edges[i + 1]), 0));
    const SW = 360, SH = 64;
    const pmax = Math.max(...pts, 1);
    const sp = svg('svg', { width: '100%', height: SH, viewBox: `0 0 ${SW} ${SH}`, preserveAspectRatio: 'none', class: 'st-spark' });
    const step = pts.length > 1 ? SW / (pts.length - 1) : SW;
    const coords = pts.map((v, i) => `${(i * step).toFixed(1)},${(SH - 3 - (v / pmax) * (SH - 6)).toFixed(1)}`);
    sp.append(svg('path', { class: 'st-spark-area', d: `M0,${SH} L${coords.join(' L')} L${SW},${SH} Z` }));
    sp.append(svg('path', { class: 'st-spark-line', d: `M${coords.join(' L')}`, 'vector-effect': 'non-scaling-stroke' }));
    const spWrap = el('div', 'st-drawer-section');
    spWrap.append(el('h3', null, r.monthly ? 'Play time per month' : 'Play time per day'), sp);

    const listWrap = el('div', 'st-drawer-section');
    listWrap.append(el('h3', null, 'Recent sessions'));
    const list = el('div', 'st-drawer-list');
    for (const q of mine.slice().reverse().slice(0, 30)) {
      const row = el('div', 'st-drawer-row');
      row.append(el('span', null, fmtDay(q[1])), el('span', 'st-muted', fmtTime(q[1])), el('b', null, fmtMin((q[2] - q[1]) / 60000)));
      list.append(row);
    }
    if (!mine.length) list.append(el('p', 'st-note', 'No sessions in this period.'));
    listWrap.append(list);

    const actions = el('div', 'st-drawer-actions');
    const open = el('button', 'btn primary');
    open.type = 'button';
    open.append(el('span', null, 'Game details'));
    open.onclick = () => { closeDrill(); window.gamePage?.open(id); };
    actions.append(open);

    const body = el('div', 'st-drawer-body');
    body.append(stats, spWrap, listWrap);
    d.append(head, body, actions);
    back.append(d);
    document.body.append(back);
    d.setAttribute('aria-modal', 'true');
    drillReturnFocus = document.activeElement;
    drawer = back;
    const releaseKeys = UI.ownKeys(drillKey);
    const releasePad = UI.padScope('stats-drill', { back: closeDrill });
    releaseDrill = () => { releaseKeys(); releasePad(); };
    requestAnimationFrame(() => back.classList.add('open'));
    x.focus();
  }

  // ---------- export ----------
  function exportCsv() {
    if (!ctx) return;
    const esc = (v) => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const iso = (ms) => new Date(ms).toISOString();
    const lines = [['game', 'game_id', 'start', 'end', 'minutes'].join(',')];
    for (const [id, s, e] of ctx.inPeriod) lines.push([gameName(id), id, iso(s), iso(e), Math.round((e - s) / 60000)].map(esc).join(','));
    const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `launchpad-sessions-${ctx.p.id}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(`Exported ${plural(ctx.inPeriod.length, 'session')}`);
  }

  // ---------- all time fallback ----------
  function allTime() {
    const games = state.games.filter((g) => g.playtime > 0).sort((a, b) => b.playtime - a.playtime);
    const total = games.reduce((s, g) => s + g.playtime, 0);
    const panel = sectionPanel('All time', total ? `${Math.round(total / 60).toLocaleString()} hours across your library` : null);
    if (!games.length) {
      panel.append(el('p', 'st-note', 'No play time reported by your launchers yet.'));
      return panel;
    }
    const top = games.slice(0, 10);
    const max = top[0].playtime;
    const rows = el('div', 'st-rows st-rows-2');
    for (const g of top) rows.append(gameRow(g, fmtMin(g.playtime), g.playtime / max, null));
    panel.append(rows);
    return panel;
  }

  registerView('stats', {
    el: host,
    render,
    onRunning: () => { render(); },
  });

  // ---------- Now playing ----------
  const np = $('#nowPlaying');
  let npTimer = null;
  let npIds = [];

  function npElapsed() {
    const since = state.runningSince.get(npIds[0]);
    return since ? fmtMin((Date.now() - since) / 60000) : 'Just started';
  }
  function npTick() {
    const t = np.querySelector('.np-time');
    if (t) t.textContent = npElapsed();
  }
  function npSchedule() {
    clearInterval(npTimer);
    npTimer = null;
    if (!np.hidden && !document.hidden) npTimer = setInterval(npTick, 30000);
  }

  function sync() {
    npIds = [...state.running].filter((id) => gameById(id));
    if (!npIds.length) {
      np.hidden = true;
      np.replaceChildren();
      npSchedule();
      return;
    }
    const g = gameById(npIds[0]);
    const card = el('button', 'np-card');
    card.type = 'button';
    card.setAttribute('aria-label', `Playing ${g.name}`);
    card.onclick = () => window.gamePage?.open(g.id);
    const info = el('div', 'np-info');
    const label = el('div', 'np-label');
    label.append(el('i', 'np-dot'), el('span', null, 'Playing'));
    if (npIds.length > 1) label.append(el('span', 'np-more', `+${npIds.length - 1} more`));
    info.append(label, el('div', 'np-name', g.name), el('div', 'np-time', npElapsed()));
    card.append(thumb(g), info);
    if (npIds.length > 1) card.dataset.tip = npIds.map((id) => gameById(id).name).join(', ');
    np.replaceChildren(card);
    np.hidden = false;
    npSchedule();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) npTick(); npSchedule(); });

  window.NowPlaying = { sync };
})();
