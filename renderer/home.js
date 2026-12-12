// Home: the landing page. Greeting and stat line, a carousel of recent games, shelves (recent,
// collections, most played, rediscover, favorites), a weekly summary and mods for your games.
// Rebuilt only when its inputs change; scroll position is kept.
(function () {
  const root = $('#homeView');
  const DAY_MS = 86400000;
  const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const CAROUSEL_MS = 8000;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  let lastSig = '';
  let activity = null; // { sessions, running } over the last 60 days, or null when unavailable
  let activityAt = 0;
  let activityLoading = false;
  let modsRequested = false;
  let modOrder = null; // shuffled mod ids, stable for the session
  let slideIndex = 0;
  let carouselTimer = null;
  const playButtons = new Map(); // button -> game id

  const visibleGames = () => state.games.filter((g) => !state.hidden.has(g.id));
  const byRecent = (a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0);
  const gameById = (id) => state.games.find((g) => g.id === id);
  const startOfDay = (ms) => new Date(ms).setHours(0, 0, 0, 0);

  function loadActivity() {
    if (activityLoading || typeof lp.getActivity !== 'function') return;
    activityLoading = true;
    Promise.resolve(lp.getActivity(Date.now() - 60 * DAY_MS))
      .then((a) => { activity = a && Array.isArray(a.sessions) ? a : null; })
      .catch(() => { activity = null; })
      .finally(() => {
        activityLoading = false;
        activityAt = Date.now();
        if (state.filter === 'home') { lastSig = ''; render(); }
      });
  }

  // All sessions including the ones still running, hidden games removed.
  function spans() {
    if (!activity) return [];
    const now = Date.now();
    const out = activity.sessions.filter(([id, s, e]) => !state.hidden.has(id) && e > s);
    for (const r of activity.running || []) if (!state.hidden.has(r.id)) out.push([r.id, r.since, now]);
    return out;
  }
  function overlap(s, e, from, to) { return Math.max(0, Math.min(e, to) - Math.max(s, from)); }

  function modsSig() {
    if (!state.mods) return state.modsLoading ? 'loading' : 'none';
    return state.mods.map((m) => `${m.id}:${m.installedVersion || ''}:${m.version || ''}`).join(',') + `:${state.busyMods?.size || 0}`;
  }

  function signature(games) {
    const parts = games.map((g) => `${g.id}:${g.lastPlayed || 0}:${g.playtime || 0}`);
    const cols = (state.collections || []).map((c) => `${c.id}:${c.name}:${(c.games || []).join('.')}`);
    return [parts.join(','), [...state.favorites].join(','), cols.join(','), modsSig(), activityAt, (modOrder || []).join(',')].join('|');
  }

  function button(cls, label, iconName, onClick, tip) {
    const b = el('button', cls);
    b.type = 'button';
    if (iconName) b.append(icon(iconName, 16));
    if (label) b.append(el('span', null, label));
    else b.setAttribute('aria-label', tip || '');
    if (tip) b.dataset.tip = tip;
    b.addEventListener('click', (e) => { e.stopPropagation(); onClick(e); });
    return b;
  }

  function playButton(g, cls = 'btn play') {
    const b = el('button', cls);
    b.type = 'button';
    b.addEventListener('click', (e) => { e.stopPropagation(); launch(g.id); });
    setPlayButton(b, state.running.has(g.id));
    playButtons.set(b, g.id);
    return b;
  }

  function openDetails(g) {
    if (window.gamePage?.open) window.gamePage.open(g.id);
    else { navigate('all'); select(g.id, true); }
  }

  function playedLine(g) {
    const bits = [];
    if (state.running.has(g.id)) bits.push('Playing now');
    else if (g.lastPlayed) bits.push(cap(timeAgo(g.lastPlayed)));
    else bits.push('Never played');
    if (g.playtime) bits.push(fmtDuration(g.playtime));
    return bits.join(' · ');
  }

  function sectionHead(title, count, ...actions) {
    const head = el('div', 'home-head');
    const t = el('h2', 'home-h', title);
    if (count != null) t.append(el('span', 'home-count', String(count)));
    const tools = el('div', 'home-head-tools');
    tools.append(...actions.filter(Boolean));
    head.append(t, tools);
    return head;
  }

  // Landscape art: header/hero for Steam, else the cover over a blurred copy, else the fallback.
  function wideArt(g, eager) {
    const box = el('div', 'home-wide-art');
    const wide = headerUrls(g);
    if (wide.length) {
      box.append(artImg(wide, () => box.append(makeFallback(g)), { eager }));
      return box;
    }
    const cover = coverUrls(g);
    if (cover.length) {
      const bg = artImg(cover, null, { eager });
      bg.className = 'home-wide-blur';
      const fg = artImg(cover, () => { bg.remove(); box.append(makeFallback(g)); }, { eager });
      fg.className = 'home-wide-fg';
      box.append(bg, fg);
      return box;
    }
    box.append(makeFallback(g));
    return box;
  }

  // ---------- header ----------
  function greeting(games) {
    const wrap = el('header', 'home-greet');
    wrap.append(el('h1', 'home-greet-title', 'Home'));
    const bits = [];
    if (activity) {
      const now = Date.now();
      const today = startOfDay(now);
      const all = spans();
      const todayMs = all.reduce((t, [, s, e]) => t + overlap(s, e, today, now), 0);
      bits.push(todayMs >= 60000 ? `${fmtDuration(Math.round(todayMs / 60000))} today` : 'Nothing played today');
      const days = new Set();
      for (const [, s, e] of all) for (let t = startOfDay(s); t <= e; t += DAY_MS) days.add(startOfDay(t));
      let streak = 0;
      let d = days.has(today) ? today : today - DAY_MS;
      while (days.has(d)) { streak++; d = startOfDay(d - DAY_MS / 2); }
      if (streak > 1) bits.push(`${streak}-day streak`);
    }
    bits.push(plural(games.length, 'game'));
    wrap.append(el('p', 'home-greet-sub', bits.join(' · ')));
    return wrap;
  }

  // ---------- carousel ----------
  function slide(g, i) {
    const sec = el('div', 'home-slide');
    sec.style.setProperty('--fh', hue(g.name));
    sec.setAttribute('role', 'group');
    sec.setAttribute('aria-roledescription', 'slide');
    sec.setAttribute('aria-label', g.name);
    const bg = el('div', 'home-feature-bg');
    const hero = heroUrls(g);
    const cover = coverUrls(g);
    const blurCover = () => {
      if (!cover.length) return;
      const c = artImg(cover, null, { eager: true });
      c.className = 'blur';
      bg.append(c);
    };
    if (hero.length) bg.append(artImg(hero, blurCover, { eager: i === 0 }));
    else blurCover();
    sec.append(bg, el('div', 'home-feature-shade'));

    const content = el('div', 'home-feature-content');
    content.append(el('div', 'home-eyebrow', i === 0 && g.lastPlayed ? 'Continue playing' : g.lastPlayed ? 'Recently played' : 'Not played yet'));
    const title = el('h2', 'home-feature-title', g.name);
    const logos = logoUrls(g);
    if (logos.length) {
      firstLoading(logos).then((u) => {
        if (!u) return;
        const img = el('img', 'home-feature-logo');
        img.src = u;
        img.alt = g.name;
        title.replaceWith(img);
      });
    }
    content.append(title, el('div', 'home-feature-meta', playedLine(g)));
    const actions = el('div', 'home-feature-actions');
    const fav = state.favorites.has(g.id);
    const favBtn = button(`btn icon glass home-fav${fav ? ' on' : ''}`, null, fav ? 'star-filled' : 'star',
      () => toggleFavorite(g.id), fav ? 'Remove from favorites' : 'Add to favorites');
    favBtn.setAttribute('aria-pressed', String(fav));
    actions.append(playButton(g), button('btn glass', 'Details', 'info', () => openDetails(g)), favBtn);
    content.append(actions);
    sec.append(content);
    sec.addEventListener('contextmenu', (e) => { e.preventDefault(); openCardMenu(g, e); });
    return sec;
  }

  function carousel(list) {
    const wrap = el('section', 'home-feature');
    wrap.setAttribute('aria-roledescription', 'carousel');
    wrap.setAttribute('aria-label', 'Recently played');
    if (slideIndex >= list.length) slideIndex = 0;
    const slides = list.map(slide);
    wrap.append(...slides);
    const dots = el('div', 'home-dots');
    const dotBtns = list.map((g, i) => {
      const d = button('home-dot', null, null, () => { show(i); restart(); }, g.name);
      dots.append(d);
      return d;
    });
    const show = (i) => {
      slideIndex = (i + list.length) % list.length;
      slides.forEach((s, k) => {
        const on = k === slideIndex;
        s.classList.toggle('active', on);
        s.inert = !on;
      });
      dotBtns.forEach((d, k) => d.setAttribute('aria-current', String(k === slideIndex)));
    };
    let paused = false;
    const restart = () => {
      clearInterval(carouselTimer);
      carouselTimer = null;
      if (list.length < 2 || reducedMotion.matches) return;
      carouselTimer = setInterval(() => {
        if (paused || !wrap.isConnected || state.filter !== 'home' || document.hidden) return;
        show(slideIndex + 1);
      }, CAROUSEL_MS);
    };
    if (list.length > 1) {
      wrap.append(
        button('home-arrow prev', null, 'chevron-left', () => { show(slideIndex - 1); restart(); }, 'Previous'),
        button('home-arrow next', null, 'chevron-right', () => { show(slideIndex + 1); restart(); }, 'Next'),
        dots);
    }
    wrap.addEventListener('mouseenter', () => { paused = true; });
    wrap.addEventListener('mouseleave', () => { paused = wrap.contains(document.activeElement); });
    wrap.addEventListener('focusin', () => { paused = true; });
    wrap.addEventListener('focusout', () => { paused = wrap.matches(':hover'); });
    show(slideIndex);
    restart();
    return wrap;
  }

  // ---------- shelves ----------
  function shelf(title, items, makeCard, cls, count) {
    const sec = el('section', `home-section home-shelf ${cls || ''}`);
    const track = el('div', 'home-track');
    track.setAttribute('role', 'list');
    const step = (dir) => track.scrollBy({ left: dir * track.clientWidth * 0.8, behavior: 'smooth' });
    const nav = el('div', 'home-shelf-nav');
    const prev = button('btn icon ghost small', null, 'chevron-left', () => step(-1), 'Previous');
    const next = button('btn icon ghost small', null, 'chevron-right', () => step(1), 'Next');
    nav.append(prev, next);
    const sync = () => {
      prev.disabled = track.scrollLeft <= 2;
      next.disabled = track.scrollLeft + track.clientWidth >= track.scrollWidth - 2;
      nav.hidden = track.scrollWidth <= track.clientWidth + 2;
    };
    track.addEventListener('scroll', sync, { passive: true });
    new ResizeObserver(sync).observe(track);
    for (const g of items) track.append(makeCard(g));
    sec.append(sectionHead(title, count, nav), track);
    requestAnimationFrame(sync);
    return sec;
  }

  function cardShell(g, cls) {
    const card = el('div', cls);
    card.setAttribute('role', 'listitem');
    card.dataset.id = g.id;
    card.draggable = true;
    card.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData(GAME_DRAG_TYPE, g.id);
      e.dataTransfer.effectAllowed = 'copy';
    });
    card.addEventListener('contextmenu', (e) => { e.preventDefault(); openCardMenu(g, e); });
    return card;
  }

  function withPlay(card, g) {
    const overlay = el('div', 'home-card-overlay');
    overlay.append(button('home-card-play', null, 'play', () => launch(g.id), `Play ${g.name}`));
    card.append(overlay);
    return card;
  }

  function wideCard(meta) {
    return (g) => {
      const card = cardShell(g, 'home-card');
      const open = el('button', 'home-card-open');
      open.type = 'button';
      open.setAttribute('aria-label', `${g.name}, details`);
      open.addEventListener('click', () => openDetails(g));
      const art = wideArt(g);
      if (state.running.has(g.id)) art.append(el('span', 'home-live', 'Playing'));
      const info = el('div', 'home-card-info');
      info.append(el('div', 'home-card-name', g.name), el('div', 'home-card-meta', meta(g)));
      open.append(art, info);
      card.append(open);
      return withPlay(card, g);
    };
  }

  function coverCard(g) {
    const card = cardShell(g, 'home-cover');
    const open = el('button', 'home-cover-open');
    open.type = 'button';
    open.setAttribute('aria-label', `${g.name}, details`);
    open.addEventListener('click', () => openDetails(g));
    const art = el('div', 'home-cover-art');
    const urls = coverUrls(g);
    if (urls.length) art.append(artImg(urls, () => art.append(makeFallback(g))));
    else art.append(makeFallback(g));
    if (state.running.has(g.id)) art.append(el('span', 'home-live', 'Playing'));
    open.append(art, el('div', 'home-card-name', g.name));
    card.append(open);
    return withPlay(card, g);
  }

  function collectionTile(c) {
    const games = (c.games || []).map(gameById).filter((g) => g && !state.hidden.has(g.id));
    const b = el('button', 'home-col');
    b.type = 'button';
    b.setAttribute('role', 'listitem');
    b.addEventListener('click', () => navigate('collection:' + c.id));
    const mosaic = el('div', 'home-col-mosaic');
    for (let i = 0; i < 4; i++) {
      const cell = el('div', 'home-col-cell');
      const g = games[i];
      if (g) {
        const urls = coverUrls(g);
        if (urls.length) cell.append(artImg(urls, () => { cell.style.setProperty('--fh', hue(g.name)); cell.classList.add('tint'); }));
        else { cell.style.setProperty('--fh', hue(g.name)); cell.classList.add('tint'); }
      }
      mosaic.append(cell);
    }
    if (!games.length) { mosaic.classList.add('empty'); mosaic.append(icon('collection', 28)); }
    const info = el('div', 'home-card-info');
    info.append(el('div', 'home-card-name', c.name), el('div', 'home-card-meta', plural(games.length, 'game')));
    b.append(mosaic, info);
    return b;
  }

  // ---------- this week ----------
  function weekPanel() {
    const sec = el('section', 'home-section');
    const p = el('div', 'panel home-panel home-week');
    const link = button('btn ghost small', 'See stats', null, () => navigate('stats'));
    link.append(icon('chevron-right', 14));
    sec.append(sectionHead('This week', null, link), p);
    if (!activity) {
      const loading = typeof lp.getActivity === 'function' && (activityLoading || !activityAt);
      p.append(el('p', 'home-muted', loading ? 'Loading' : 'No sessions this week.'));
      return sec;
    }
    const now = Date.now();
    const today = startOfDay(now);
    const dow = (new Date(today).getDay() + 6) % 7; // Monday = 0
    const weekStart = today - dow * DAY_MS;
    const perDay = new Array(7).fill(0);
    const all = spans();
    let total = 0;
    let prevTotal = 0;
    let sessions = 0;
    const from = now - 7 * DAY_MS;
    for (const [, s, e] of all) {
      const o = overlap(s, e, from, now);
      if (o) { total += o; sessions++; }
      prevTotal += overlap(s, e, from - 7 * DAY_MS, from);
      for (let i = 0; i < 7; i++) {
        const d0 = startOfDay(weekStart + i * DAY_MS + DAY_MS / 2);
        const d1 = startOfDay(d0 + DAY_MS * 1.5);
        perDay[i] += overlap(s, e, d0, d1);
      }
    }
    const stats = el('dl', 'stat-row home-week-stats');
    const stat = (k, v, extra) => {
      const d = el('div', 'stat');
      const dd = el('dd', null, v);
      if (extra) dd.append(extra);
      d.append(el('dt', null, k), dd);
      return d;
    };
    let delta = null;
    const tMin = Math.round(total / 60000);
    const pMin = Math.round(prevTotal / 60000);
    if (pMin > 0) {
      const pct = Math.round(((tMin - pMin) / pMin) * 100);
      delta = el('span', `home-delta ${pct >= 0 ? 'up' : 'down'}`, `${pct >= 0 ? '+' : ''}${pct}%`);
      delta.dataset.tip = `${fmtDuration(pMin)} the week before`;
    }
    stats.append(stat('Play time', fmtDuration(tMin) || 'None', delta), stat('Sessions', String(sessions)));
    p.append(stats);

    const max = Math.max(...perDay, 1);
    const bars = el('div', 'home-bars');
    bars.setAttribute('role', 'list');
    bars.setAttribute('aria-label', 'Play time per day this week');
    perDay.forEach((ms, i) => {
      const col = el('div', `home-bar${i === dow ? ' today' : ''}${i > dow ? ' future' : ''}`);
      col.setAttribute('role', 'listitem');
      const label = fmtDuration(Math.round(ms / 60000)) || 'No play';
      col.setAttribute('aria-label', `${WEEKDAYS[i]}: ${label}`);
      const track = el('div', 'home-bar-track');
      if (ms) track.append(el('b', 'home-bar-val', ms >= 3600000 ? `${Math.round(ms / 360000) / 10}h` : `${Math.round(ms / 60000)}m`));
      const fill = el('i');
      fill.style.height = ms ? `${Math.max(4, (ms / max) * 100)}%` : '0';
      track.append(fill);
      col.append(track, el('span', null, WEEKDAYS[i].slice(0, 3)));
      bars.append(col);
    });
    p.append(bars);
    return sec;
  }

  // ---------- mods ----------
  function shuffled(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  function pickMods() {
    const usable = (state.mods || []).filter((m) => !m.broken);
    const installedGame = (m) => !!gameById(m.gameId);
    if (!modOrder || modOrder.some((id) => !usable.some((m) => m.id === id))) {
      const mine = shuffled(usable.filter(installedGame));
      const rest = shuffled(usable.filter((m) => !installedGame(m)));
      modOrder = [...mine, ...rest].slice(0, 6).map((m) => m.id);
    }
    return modOrder.map((id) => usable.find((m) => m.id === id)).filter(Boolean);
  }

  function modCard(m) {
    const game = gameById(m.gameId);
    const card = el('div', 'home-mod');
    card.setAttribute('role', 'listitem');
    const open = el('button', 'home-mod-open');
    open.type = 'button';
    open.setAttribute('aria-label', `${m.name}, details`);
    open.addEventListener('click', () => window.ModsUI?.openDetails(m.id));
    const thumb = el('div', 'home-mod-thumb');
    const urls = [lpImg(m.imageUrl), ...(game ? [...headerUrls(game), ...heroUrls(game), ...coverUrls(game)] : [])].filter(Boolean);
    const fallback = () => thumb.prepend(makeFallback({ name: m.gameName || m.name, icon: game?.icon }));
    if (urls.length) thumb.append(artImg(urls, fallback)); else fallback();
    if (m.category) thumb.append(el('span', 'badge solid home-mod-cat', m.category));
    const body = el('div', 'home-mod-body');
    const name = el('div', 'home-mod-name', m.name);
    if (m.version) name.append(el('small', null, `v${m.version}`));
    body.append(name, el('div', 'home-mod-for', `for ${m.gameName || 'unknown game'}`));
    if (m.description) body.append(el('p', 'home-mod-desc', m.description));
    open.append(thumb, body);

    const foot = el('div', 'home-mod-foot');
    const busy = state.busyMods?.has(m.id);
    const outdated = m.installedVersion && m.version && m.installedVersion !== m.version;
    if (m.installedVersion && !outdated) {
      const s = el('span', 'home-mod-state');
      s.append(icon('check', 14), el('span', null, m.disabled ? 'Installed, disabled' : 'Installed'));
      foot.append(s);
    } else {
      const label = busy ? (outdated ? 'Updating' : 'Installing') : outdated ? `Update to v${m.version}` : 'Install';
      const b = button(`btn small ${outdated ? 'primary' : 'secondary'}`, label, busy ? null : 'download',
        () => { if (typeof modAction === 'function') modAction(m, 'install'); });
      if (busy) b.prepend(el('span', 'spinner'));
      b.disabled = !game || !!busy || !!m.error;
      if (!game) b.dataset.tip = `Install ${m.gameName || 'the game'} first`;
      foot.append(b);
    }
    card.append(open, foot);
    return card;
  }

  function modSection() {
    if (!state.mods) {
      if (!modsRequested && !state.modsLoading && typeof loadMods === 'function') {
        modsRequested = true;
        Promise.resolve(loadMods()).catch(() => {}).finally(() => { if (state.filter === 'home') render(); });
      }
      if (state.modsError) return null;
      const sec = el('section', 'home-section home-mods');
      sec.append(sectionHead('Mods'));
      const grid = el('div', 'home-mod-grid');
      for (let i = 0; i < 4; i++) grid.append(el('div', 'home-mod skeleton shimmer'));
      sec.append(grid);
      return sec;
    }
    const mods = pickMods();
    if (!mods.length) return null;
    const updates = state.mods.filter((m) => !m.broken && m.installedVersion && m.version && m.installedVersion !== m.version).length;
    const sec = el('section', 'home-section home-mods');
    const tools = [];
    if (updates && window.ModsUI?.updateAll) {
      tools.push(el('span', 'home-mod-updates', plural(updates, 'update')));
      tools.push(button('btn primary small', 'Update all', 'download', () => ModsUI.updateAll()));
    }
    if (state.mods.filter((m) => !m.broken).length > mods.length) {
      tools.push(button('btn ghost small', 'Shuffle', 'shuffle', () => { modOrder = null; pickMods(); render(); }));
    }
    const all = button('btn ghost small', 'Browse all', null, () => navigate('mods'));
    all.append(icon('chevron-right', 14));
    tools.push(all);
    sec.append(sectionHead('Mods', null, ...tools));
    const grid = el('div', 'home-mod-grid');
    grid.setAttribute('role', 'list');
    for (const m of mods) grid.append(modCard(m));
    sec.append(grid);
    return sec;
  }

  function welcome() {
    const wrap = el('div', 'home-welcome');
    const text = 'Steam, Epic, GOG and Ubisoft games are detected automatically.';
    if (window.UI?.emptyState) {
      UI.emptyState(wrap, { icon: 'gamepad', title: 'No games found', text, action: { label: 'Add game', onClick: () => openModal(null) } });
    } else {
      wrap.append(el('h2', 'home-h', 'No games found'), el('p', 'home-muted', text),
        button('btn primary', 'Add game', 'plus', () => openModal(null)));
    }
    return wrap;
  }

  // ---------- render ----------
  function renderHome() {
    if (!activityAt || Date.now() - activityAt > 60000) loadActivity();
    const games = visibleGames();
    const sig = signature(games);
    if (sig === lastSig && root.firstChild) { syncRunning(); return; }
    lastSig = sig;
    const scroll = root.scrollTop;
    playButtons.clear();
    clearInterval(carouselTimer);
    carouselTimer = null;

    const page = el('div', 'home-page');
    if (!games.length) {
      page.append(welcome());
      root.replaceChildren(page);
      return;
    }

    const recent = games.filter((g) => g.lastPlayed).sort(byRecent);
    const byPlaytime = [...games].sort((a, b) => (b.playtime || 0) - (a.playtime || 0));
    const featured = recent.length ? recent.slice(0, 5) : byPlaytime.slice(0, 3);
    page.append(greeting(games), carousel(featured));

    const used = new Set(featured.map((g) => g.id));
    const shelfRecent = recent.filter((g) => !used.has(g.id)).slice(0, 12);
    if (shelfRecent.length) page.append(shelf('Recently played', shelfRecent, wideCard(playedLine), 'home-wide'));
    shelfRecent.forEach((g) => used.add(g.id));

    const row = el('div', 'home-row');
    row.append(weekPanel());
    const mods = modSection();
    if (mods) row.append(mods);
    else row.classList.add('single');
    page.append(row);

    const cols = (state.collections || []);
    if (cols.length) {
      const sec = el('section', 'home-section home-shelf home-cols');
      const track = el('div', 'home-track');
      track.setAttribute('role', 'list');
      cols.forEach((c) => track.append(collectionTile(c)));
      sec.append(sectionHead('Collections', cols.length), track);
      page.append(sec);
    }

    const favs = games.filter((g) => state.favorites.has(g.id)).sort(byRecent);
    if (favs.length) page.append(shelf('Favorites', favs, coverCard, 'home-covers', favs.length));

    const most = byPlaytime.filter((g) => g.playtime >= 60 && !used.has(g.id)).slice(0, 12);
    if (most.length) page.append(shelf('Most played', most, coverCard, 'home-covers'));

    const cutoff = Date.now() - 30 * DAY_MS;
    const dusty = games.filter((g) => g.playtime >= 300 && g.lastPlayed && g.lastPlayed < cutoff)
      .sort((a, b) => b.playtime - a.playtime).slice(0, 12);
    if (dusty.length) {
      page.append(shelf('Not played recently', dusty,
        wideCard((g) => `Last played ${fmtDate(g.lastPlayed)} · ${fmtDuration(g.playtime)}`), 'home-wide'));
    }

    root.replaceChildren(page);
    root.scrollTop = scroll;
  }

  function syncRunning() {
    for (const [b, id] of playButtons) {
      if (!b.isConnected) { playButtons.delete(b); continue; }
      setPlayButton(b, state.running.has(id));
    }
  }

  function onRunning() {
    syncRunning();
    activityAt = 0; // refetch; the rebuild follows when the activity arrives
    loadActivity();
  }

  registerView('home', { el: root, render: renderHome, onRunning });
  window.Home = { refresh: () => { lastSig = ''; activityAt = 0; if (state.filter === 'home') render(); } };
})();
