// Library insights: all-time, library-wide panels rendered at the bottom of the Stats view.
(function () {
  const DAY = 864e5;
  const GB = 1024 ** 3;
  const DORMANT_DAYS = 60;
  const STALE_DAYS = 90;

  let lastKey = null;
  let lastEl = null;

  const hours = (min) => min / 60;
  const fmtHours = (min) => {
    if (!min) return '0 h';
    const h = hours(min);
    if (h < 1) return `${Math.max(1, Math.round(min))} min`;
    return `${(h < 10 ? Math.round(h * 10) / 10 : Math.round(h)).toLocaleString()} h`;
  };
  const pct = (part, total) => (total > 0 ? part / total * 100 : 0);
  const fmtPct = (p) => (p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`);
  const neverPlayed = (g) => !(g.playtime > 0) && !g.lastPlayed;

  function inputKey(games) {
    let k = `${games.length}|${new Date().toDateString()}`;
    for (const g of games) k += `|${g.id}:${g.playtime || 0}:${g.lastPlayed || 0}:${g.size || 0}`;
    return k;
  }

  function panel(cls, title, sub) {
    const p = el('div', `panel sl-panel ${cls}`);
    const head = el('div', 'sl-head');
    head.append(el('h3', 'sl-title', title));
    if (sub) head.append(el('span', 'sl-sub', sub));
    p.append(head);
    return p;
  }

  function thumb(g, cls = 'sl-thumb') {
    const t = el('div', cls);
    const urls = coverUrls(g);
    const fb = () => t.append(makeFallback(g));
    if (urls.length) t.append(artImg(urls, fb));
    else fb();
    return t;
  }

  function openGame(id) {
    if (window.gamePage?.open) window.gamePage.open(id);
    else select(id, true);
  }

  function bar(fraction, cls = '') {
    const b = el('div', `sl-bar ${cls}`);
    const f = el('div', 'sl-bar-fill');
    f.style.width = `${Math.max(0, Math.min(1, fraction)) * 100}%`;
    b.append(f);
    return b;
  }

  // 1. Overview tiles.
  function overview(games, totalMin) {
    const p = el('div', 'sl-tiles');
    const played = games.filter((g) => !neverPlayed(g)).length;
    const backlog = games.length - played;
    const size = games.reduce((s, g) => s + (g.size || 0), 0);
    const installed = games.filter((g) => g.size > 0).length;

    const tile = (label, value, note) => {
      const t = el('div', 'panel sl-tile');
      t.append(el('div', 'sl-tile-label', label), el('div', 'sl-tile-value', value));
      if (note) t.append(note instanceof Node ? note : el('div', 'sl-tile-note', note));
      return t;
    };

    const playedNote = el('div', 'sl-tile-note');
    playedNote.append(bar(games.length ? played / games.length : 0, 'slim'),
      el('span', null, backlog ? `${plural(backlog, 'game')} in backlog · ${fmtPct(pct(backlog, games.length))}` : 'Nothing left unplayed'));

    p.append(
      tile('Games', games.length.toLocaleString(), `${installed.toLocaleString()} installed`),
      tile('Play time, all time', fmtHours(totalMin), totalMin ? `${Math.round(hours(totalMin) / 24).toLocaleString()} days of play` : 'No play time yet'),
      tile('Played', `${played} of ${games.length}`, playedNote),
      tile('Install size', fmtSize(size) || '0 GB', installed ? `Avg ${fmtSize(size / installed)} per game` : 'Nothing installed')
    );
    return p;
  }

  // 2. Play time by source.
  function bySource(games, totalMin) {
    const p = panel('sl-sources', 'Play time by source');
    const groups = new Map();
    for (const g of games) {
      const s = groups.get(g.source) || { source: g.source, min: 0, count: 0 };
      s.min += g.playtime || 0;
      s.count++;
      groups.set(g.source, s);
    }
    const rows = [...groups.values()].sort((a, b) => b.min - a.min || b.count - a.count);
    const max = rows[0]?.min || 0;
    const list = el('div', 'sl-rows');
    for (const r of rows) {
      const row = el('div', 'sl-src-row');
      row.dataset.tip = `${SOURCE_LABEL[r.source] || r.source}: ${fmtDuration(r.min) || 'no play time'}, ${plural(r.count, 'game')}`;
      const top = el('div', 'sl-src-top');
      top.append(el('span', 'sl-src-name', SOURCE_LABEL[r.source] || cap(r.source || 'Other')),
        el('span', 'sl-src-count', plural(r.count, 'game')),
        el('span', 'sl-num', fmtHours(r.min)),
        el('span', 'sl-num sl-dim sl-share', fmtPct(pct(r.min, totalMin))));
      row.append(top, bar(max ? r.min / max : 0));
      list.append(row);
    }
    p.append(list);
    return p;
  }

  // 3. All-time top 10.
  function top10(games, totalMin) {
    const ranked = games.filter((g) => g.playtime > 0).sort((a, b) => b.playtime - a.playtime).slice(0, 10);
    const p = panel('sl-top', 'Most played, all time', ranked.length ? 'Share of library play time' : null);
    if (!ranked.length) { p.append(el('p', 'sl-empty', 'No play time recorded yet.')); return p; }
    const max = ranked[0].playtime;
    const list = el('ol', 'sl-top-list');
    ranked.forEach((g, i) => {
      const li = el('li', 'sl-top-row');
      li.tabIndex = 0;
      li.addEventListener('click', () => openGame(g.id));
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') openGame(g.id); });
      const main = el('div', 'sl-top-main');
      const line = el('div', 'sl-top-line');
      line.append(el('span', 'sl-top-name', g.name), el('span', 'sl-num', fmtHours(g.playtime)));
      main.append(line, bar(g.playtime / max));
      li.append(el('span', 'sl-rank', String(i + 1)), thumb(g), main, el('span', 'sl-num sl-dim sl-share', fmtPct(pct(g.playtime, totalMin))));
      list.append(li);
    });
    p.append(list);
    return p;
  }

  // 4. Backlog.
  function backlog(games) {
    const items = games.filter(neverPlayed).sort((a, b) => a.name.localeCompare(b.name));
    const p = panel('sl-backlog', items.length ? `Not played yet · ${items.length}` : 'Not played yet');
    if (!items.length) { p.append(el('p', 'sl-empty', 'All games have been played.')); return p; }
    const grid = el('div', 'sl-cover-grid');
    for (const g of items.slice(0, 12)) {
      const c = thumb(g, 'sl-cover');
      c.tabIndex = 0;
      c.dataset.tip = g.name;
      c.addEventListener('click', () => openGame(g.id));
      c.addEventListener('keydown', (e) => { if (e.key === 'Enter') openGame(g.id); });
      grid.append(c);
    }
    const pick = el('button', 'btn ghost small sl-pick');
    pick.append(icon('shuffle', 14), document.createTextNode('Random'));
    pick.addEventListener('click', () => openGame(items[Math.floor(Math.random() * items.length)].id));
    p.querySelector('.sl-head').append(pick);
    p.append(grid);
    if (items.length > 12) p.append(el('div', 'sl-foot sl-dim', `+${items.length - 12} more`));
    return p;
  }

  // 5. Storage vs play time.
  function storage(games, now) {
    const installs = games.filter((g) => g.size > 0).sort((a, b) => b.size - a.size).slice(0, 8);
    const p = panel('sl-storage', 'Storage vs play time', installs.length ? 'Largest installs' : null);
    if (!installs.length) { p.append(el('p', 'sl-empty', 'No install sizes known yet.')); return p; }
    const head = el('div', 'sl-st-row sl-st-head');
    head.append(el('span', null, 'Game'), el('span', 'sl-num', 'Size'), el('span', 'sl-num', 'Played'), el('span', 'sl-num', 'Hours / GB'), el('span'));
    const list = el('div', 'sl-st-list');
    list.append(head);
    const bigLimit = Math.max(10 * GB, installs[Math.min(2, installs.length - 1)].size * 0.5);
    for (const g of installs) {
      const gb = g.size / GB;
      const ratio = hours(g.playtime || 0) / gb;
      const stale = !g.lastPlayed || now - g.lastPlayed > STALE_DAYS * DAY;
      const flagged = g.size >= bigLimit && (ratio < 0.5 || stale);
      const row = el('div', `sl-st-row${flagged ? ' flagged' : ''}`);
      const name = el('button', 'sl-st-name');
      name.append(el('span', 'sl-ellipsis', g.name));
      name.addEventListener('click', () => openGame(g.id));
      if (flagged) {
        const b = el('span', 'badge warning sl-badge', 'Rarely played');
        b.dataset.tip = stale ? `Not played in ${STALE_DAYS}+ days` : 'Little play time for its size';
        name.append(b);
      }
      const ratioCell = el('span', 'sl-num', gb < 0.05 ? '-' : (ratio < 10 ? ratio.toFixed(1) : Math.round(ratio).toLocaleString()));
      const actions = el('span', 'sl-st-act');
      if (g.installDir) {
        const open = el('button', 'btn ghost small icon');
        open.dataset.tip = 'Open folder';
        open.setAttribute('aria-label', `Open ${g.name} folder`);
        open.append(icon('folder', 14));
        open.addEventListener('click', () => lp.openFolder(g.id));
        actions.append(open);
      }
      row.append(name, el('span', 'sl-num', fmtSize(g.size)), el('span', 'sl-num', fmtHours(g.playtime || 0)), ratioCell, actions);
      list.append(row);
    }
    p.append(list);
    return p;
  }

  // 6. Dormant favorites.
  function dormant(games, now) {
    const items = games
      .filter((g) => g.playtime >= 300 && g.lastPlayed && now - g.lastPlayed > DORMANT_DAYS * DAY)
      .sort((a, b) => b.playtime - a.playtime)
      .slice(0, 5);
    const p = panel('sl-dormant', 'Not played recently', items.length ? `Over ${DORMANT_DAYS} days` : null);
    if (!items.length) { p.append(el('p', 'sl-empty', 'None.')); return p; }
    const list = el('div', 'sl-rows');
    for (const g of items) {
      const row = el('div', 'sl-dm-row');
      const info = el('button', 'sl-dm-info');
      info.append(el('span', 'sl-dm-name', g.name), el('span', 'sl-dim', `${fmtHours(g.playtime)} · Last played ${fmtDate(g.lastPlayed)}`));
      info.addEventListener('click', () => openGame(g.id));
      const play = el('button', 'btn secondary small');
      const running = state.running?.has(g.id);
      play.append(icon('play', 12), document.createTextNode(running ? 'Running' : 'Play'));
      play.disabled = !!running;
      play.addEventListener('click', () => launch(g.id));
      row.append(thumb(g), info, play);
      list.append(row);
    }
    p.append(list);
    return p;
  }

  // 7. Concentration of play time.
  function composition(games, totalMin) {
    const p = panel('sl-comp', 'Where your time goes');
    const played = games.filter((g) => g.playtime > 0).sort((a, b) => b.playtime - a.playtime);
    if (!played.length || !totalMin) { p.append(el('p', 'sl-empty', 'No play time recorded yet.')); return p; }
    const n = Math.min(3, played.length);
    const topShare = pct(played.slice(0, n).reduce((s, g) => s + g.playtime, 0), totalMin);
    const lead = el('p', 'sl-comp-lead');
    lead.append(document.createTextNode(n === 1 ? 'Your top game is ' : `Your top ${n} games are `),
      el('strong', null, fmtPct(topShare)), document.createTextNode(' of all play time.'));

    // Each game a segment, largest first; the top three carry the accent.
    const strip = el('div', 'sl-strip');
    let acc = 0;
    played.forEach((g, i) => {
      const seg = el('div', `sl-seg${i < n ? ' top' : ''}`);
      seg.style.flexGrow = String(g.playtime);
      acc += g.playtime;
      seg.dataset.tip = `${g.name}: ${fmtHours(g.playtime)} (${fmtPct(pct(g.playtime, totalMin))}, ${fmtPct(pct(acc, totalMin))} cumulative)`;
      strip.append(seg);
    });

    // How many games it takes to reach half and 80% of play time.
    const reach = (target) => {
      let s = 0;
      for (let i = 0; i < played.length; i++) { s += played[i].playtime; if (s >= totalMin * target) return i + 1; }
      return played.length;
    };
    const stats = el('dl', 'stat-row sl-comp-stats');
    const stat = (label, value) => { const d = el('div', 'stat'); d.append(el('dt', null, label), el('dd', null, value)); return d; };
    stats.append(
      stat('Half of play time', plural(reach(0.5), 'game')),
      stat('80% of play time', plural(reach(0.8), 'game')),
      stat('With play time', `${played.length} of ${games.length}`)
    );
    const legend = el('div', 'sl-legend');
    const key = (cls, text) => { const k = el('span', 'sl-key'); k.append(el('i', cls), document.createTextNode(text)); return k; };
    legend.append(key('top', n === 1 ? 'Top game' : `Top ${n}`), key('', 'Everything else, largest first'));
    p.append(lead, strip, legend, stats);
    return p;
  }

  function render(host, ctx = {}) {
    if (!host) return;
    const games = (ctx.games || []).slice();
    const key = inputKey(games);
    if (host === lastEl && key === lastKey && host.childElementCount) return;
    lastEl = host;
    lastKey = key;

    const now = Date.now();
    const totalMin = games.reduce((s, g) => s + (g.playtime || 0), 0);
    host.classList.add('sl-root');
    host.replaceChildren();
    const head = el('div', 'sl-section-head');
    head.append(el('h2', 'section-title', 'Library insights'), el('span', 'sl-sub', 'All time'));
    host.append(head);
    if (!games.length) { host.append(el('p', 'sl-empty', 'Your library is empty.')); return; }

    // Two independent columns so a tall panel never leaves holes beside it; they wrap to one when narrow.
    const grid = el('div', 'sl-grid');
    const left = el('div', 'sl-col');
    const right = el('div', 'sl-col');
    left.append(top10(games, totalMin), composition(games, totalMin));
    right.append(bySource(games, totalMin), storage(games, now), dormant(games, now), backlog(games));
    grid.append(left, right);
    host.append(overview(games, totalMin), grid);
  }

  window.StatsLibrary = { render };
})();
