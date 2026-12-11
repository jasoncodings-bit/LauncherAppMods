// Couch mode: a fullscreen, controller-first view of the library for playing from the sofa.
// Uses renderer.js globals (state, launch, render, select, coverUrls, heroUrls, logoUrls,
// firstLoading, makeFallback, timeAgo, hue, toast, lp) and the shared poller in gamepad.js.
// Hooks: renderer.js calls couch.libraryLoaded(lib) after each load and couch.refresh() on render.
(() => {
  const pad = window.gamepad;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const C = {
    open: false,
    built: false,
    dirty: true,
    rows: [],          // [{ key, title, games, el, track, col, scroll, visited }]
    r: 0,              // focused row
    tiles: new Map(),  // `${rowKey}:${gameId}` -> tile element (reused across refreshes)
    art: new Map(),    // gameId -> { bg, blurred, logo } once resolved
    startChecked: false,
  };
  let root, rowsEl, infoEl, titleEl, logoEl, metaEl, playEl, hintsL, hintsR, clockEl, padEl, bgLayers, bgActive = 0;

  // ---------- small helpers ----------
  const make = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const icon = (name, fallback) => {
    const s = window.icon?.(name);
    return typeof s === 'string' && s.trim() ? s : fallback;
  };
  const SVG = {
    tv: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="4.5" width="19" height="12.5" rx="2"/><path d="M8 20.5h8M12 17v3.5"/></svg>',
    pad: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 7h9a4.5 4.5 0 0 1 4.4 3.6l.9 4.6a2.6 2.6 0 0 1-4.5 2.2L15.5 15h-7l-1.8 2.4a2.6 2.6 0 0 1-4.5-2.2l.9-4.6A4.5 4.5 0 0 1 7.5 7z"/><path d="M7.5 10v3M6 11.5h3"/><circle cx="16" cy="10.5" r=".6" fill="currentColor"/><circle cx="17.6" cy="12.6" r=".6" fill="currentColor"/></svg>',
    star: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z" fill="currentColor"/></svg>',
  };
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
  const gameById = (id) => state.games.find((g) => g.id === id);
  const modsFor = (id) => (state.mods || []).filter((m) => m.gameId === id);
  const focusedRow = () => C.rows[C.r];
  const focusedGame = () => { const row = focusedRow(); return row ? row.games[row.col] : null; };

  // ---------- DOM ----------
  function build() {
    if (C.built) return;
    C.built = true;
    root = make('div');
    root.id = 'couch';
    root.hidden = true;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Couch mode');
    root.innerHTML = `
      <div class="couch-bg"><div class="couch-bg-layer"></div><div class="couch-bg-layer"></div><div class="couch-shade"></div></div>
      <header class="couch-top">
        <div class="couch-brand"><span class="brand-dot"></span>Launchpad</div>
        <div class="couch-status"><span class="couch-pad" hidden></span><span class="couch-clock"></span></div>
      </header>
      <section class="couch-info" aria-live="polite">
        <img class="couch-logo" alt="" hidden />
        <h1 class="couch-title"></h1>
        <div class="couch-meta"></div>
        <button type="button" class="couch-play"></button>
      </section>
      <div class="couch-rows-viewport"><div class="couch-rows"></div></div>
      <div class="couch-empty" hidden>No games yet. Add some from the library first.</div>
      <footer class="couch-hints"><div class="couch-hints-left"></div><div class="couch-hints-right"></div></footer>`;
    document.body.append(root);
    const q = (s) => root.querySelector(s);
    rowsEl = q('.couch-rows');
    infoEl = q('.couch-info');
    titleEl = q('.couch-title');
    logoEl = q('.couch-logo');
    metaEl = q('.couch-meta');
    playEl = q('.couch-play');
    hintsL = q('.couch-hints-left');
    hintsR = q('.couch-hints-right');
    clockEl = q('.couch-clock');
    padEl = q('.couch-pad');
    bgLayers = [...root.querySelectorAll('.couch-bg-layer')];

    playEl.addEventListener('click', () => act('confirm'));
    logoEl.addEventListener('error', () => { logoEl.hidden = true; titleEl.hidden = false; });
    root.addEventListener('wheel', onWheel, { passive: true });
    // TV-friendly: hide the mouse cursor when it isn't being used
    let cursorTimer;
    root.addEventListener('mousemove', () => {
      root.classList.remove('hide-cursor');
      clearTimeout(cursorTimer);
      cursorTimer = setTimeout(() => root.classList.add('hide-cursor'), 2500);
    });
    window.addEventListener('resize', () => C.open && layout(false));
  }

  function makeTile(g, rowKey) {
    const key = `${rowKey}:${g.id}`;
    let t = C.tiles.get(key);
    if (!t) {
      t = make('button', 'couch-tile');
      t.type = 'button';
      t.tabIndex = -1;
      t.dataset.id = g.id;
      const art = make('div', 'couch-tile-art');
      const urls = coverUrls(g);
      const fallback = () => art.prepend(typeof makeFallback === 'function' ? makeFallback(g) : make('div', 'fallback', g.name));
      if (urls.length) {
        const img = make('img');
        img.draggable = false;
        img.decoding = 'async';
        let i = 0;
        img.onerror = () => { if (++i < urls.length) img.src = urls[i]; else { img.remove(); fallback(); } };
        img.src = urls[0];
        art.append(img);
      } else fallback();
      const fav = make('span', 'couch-tile-fav');
      fav.innerHTML = icon('star', SVG.star);
      art.append(fav);
      t.append(art, make('div', 'couch-tile-name', g.name));
      t.addEventListener('click', () => onTileClick(t));
      C.tiles.set(key, t);
    }
    t.classList.toggle('is-fav', state.favorites.has(g.id));
    t.classList.remove('focus');
    return t;
  }

  function computeRows() {
    const games = [...state.games];
    const recent = games.filter((g) => g.lastPlayed).sort((a, b) => b.lastPlayed - a.lastPlayed || byName(a, b)).slice(0, 20);
    const favs = games.filter((g) => state.favorites.has(g.id)).sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0) || byName(a, b));
    const all = games.slice().sort(byName);
    const modded = games.filter((g) => modsFor(g.id).length).sort(byName);
    return [
      { key: 'continue', title: 'Continue playing', games: recent },
      { key: 'favorites', title: 'Favorites', games: favs },
      { key: 'all', title: 'All games', games: all },
      { key: 'mods', title: 'Has mods', games: modded },
    ].filter((r) => r.games.length);
  }

  // Rebuild rows from state, keeping focus on the same game (or column) where possible.
  function rebuild() {
    C.dirty = false;
    const old = new Map(C.rows.map((r) => [r.key, r]));
    const prevRow = focusedRow();
    const prevGame = focusedGame();
    const rows = computeRows();
    for (const row of rows) {
      const o = old.get(row.key);
      row.visited = o?.visited || false;
      row.scroll = o?.scroll || 0;
      const keep = o ? row.games.findIndex((g) => g.id === o.games[o.col]?.id) : -1;
      row.col = keep >= 0 ? keep : Math.min(o?.col || 0, row.games.length - 1);
      row.el = make('section', 'couch-row');
      row.el.dataset.key = row.key;
      const head = make('h2', 'couch-row-title', row.title);
      head.append(make('span', 'couch-row-count', String(row.games.length)));
      row.track = make('div', 'couch-track');
      row.track.append(...row.games.map((g) => makeTile(g, row.key)));
      row.el.append(head, row.track);
    }
    // drop cached tiles that are gone
    const live = new Set(rows.flatMap((r) => r.games.map((g) => `${r.key}:${g.id}`)));
    for (const k of C.tiles.keys()) if (!live.has(k)) C.tiles.delete(k);

    C.rows = rows;
    rowsEl.replaceChildren(...rows.map((r) => r.el));
    const ri = prevRow ? rows.findIndex((r) => r.key === prevRow.key) : -1;
    C.r = ri >= 0 ? ri : Math.min(C.r, Math.max(0, rows.length - 1));
    if (ri < 0 && prevGame) {
      // focused row vanished (e.g. last favorite removed): find the game elsewhere
      const r2 = rows.findIndex((r) => r.games.some((g) => g.id === prevGame.id));
      if (r2 >= 0) { C.r = r2; rows[r2].col = rows[r2].games.findIndex((g) => g.id === prevGame.id); }
    }
    root.querySelector('.couch-empty').hidden = rows.length > 0;
    infoEl.hidden = rows.length === 0;
    layout(false);
    updateInfo();
  }

  // ---------- focus & scrolling ----------
  function layout(animate = true) {
    if (!C.rows.length) return;
    root.classList.toggle('no-anim', !animate);
    C.rows.forEach((row, i) => {
      row.el.classList.toggle('active', i === C.r);
      row.el.classList.toggle('above', i < C.r);
      row.track.querySelectorAll('.couch-tile.focus').forEach((t) => t.classList.remove('focus'));
    });
    const row = focusedRow();
    row.visited = true;
    const tile = row.track.children[row.col];
    if (tile) tile.classList.add('focus');
    // vertical: focused row sits at the top of the viewport
    rowsEl.style.transform = `translate3d(0, ${-row.el.offsetTop}px, 0)`;
    // horizontal: keep the focused tile visible with a tile of look-ahead on both sides
    for (const r of C.rows) scrollRow(r);
    if (!animate) { void rowsEl.offsetWidth; requestAnimationFrame(() => root.classList.remove('no-anim')); }
  }

  function scrollRow(row) {
    const tiles = row.track.children;
    const tile = tiles[row.col];
    if (!tile) return;
    const view = row.track.parentElement.clientWidth;
    const pad = parseFloat(getComputedStyle(row.track).paddingLeft) || 0;
    const w = tile.offsetWidth;
    const step = tiles[1] ? tiles[1].offsetLeft - tiles[0].offsetLeft : w;
    const last = tiles[tiles.length - 1];
    const max = Math.max(0, last.offsetLeft + last.offsetWidth + pad - view);
    const left = tile.offsetLeft - pad - (row.col > 0 ? step * 0.6 : 0);
    const right = tile.offsetLeft + w + pad + (row.col < tiles.length - 1 ? step * 0.6 : 0) - view;
    let s = row.scroll;
    if (left < s) s = left;
    if (right > s) s = right;
    row.scroll = Math.max(0, Math.min(max, s));
    row.track.style.transform = `translate3d(${-row.scroll}px, 0, 0)`;
  }

  function moveH(d) {
    const row = focusedRow();
    if (!row) return;
    const next = Math.max(0, Math.min(row.games.length - 1, row.col + d));
    if (next === row.col) return bump(d < 0 ? 'left' : 'right');
    row.col = next;
    focusChanged();
  }

  function moveV(d) {
    const next = C.r + d;
    if (next < 0 || next >= C.rows.length) return bump(d < 0 ? 'up' : 'down');
    const from = focusedRow();
    const to = C.rows[next];
    if (!to.visited) {
      // first visit: pick the tile closest to where the focus is on screen
      const ft = from.track.children[from.col];
      const x = ft ? ft.offsetLeft - from.scroll + ft.offsetWidth / 2 : 0;
      let best = 0, bestD = Infinity;
      [...to.track.children].forEach((t, i) => {
        const dx = Math.abs(t.offsetLeft - to.scroll + t.offsetWidth / 2 - x);
        if (dx < bestD) { bestD = dx; best = i; }
      });
      to.col = best;
    }
    C.r = next;
    focusChanged();
  }

  function bump(dir) {
    if (reduceMotion.matches) return;
    const tile = focusedRow()?.track.children[focusedRow().col];
    if (!tile) return;
    tile.classList.remove('bump-left', 'bump-right', 'bump-up', 'bump-down');
    void tile.offsetWidth;
    tile.classList.add(`bump-${dir}`);
    setTimeout(() => tile.classList.remove(`bump-${dir}`), 260);
  }

  function focusChanged() {
    layout(true);
    updateInfo();
  }

  function onTileClick(tile) {
    const r = C.rows.findIndex((row) => row.track === tile.parentElement);
    if (r < 0) return;
    const col = [...tile.parentElement.children].indexOf(tile);
    if (r === C.r && col === C.rows[r].col) return act('confirm');
    C.r = r;
    C.rows[r].col = col;
    focusChanged();
  }

  let wheelLock = 0;
  function onWheel(e) {
    const now = performance.now();
    if (now < wheelLock) return;
    const horiz = Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey;
    const d = horiz ? (e.deltaX || e.deltaY) : e.deltaY;
    if (Math.abs(d) < 4) return;
    wheelLock = now + (horiz ? 70 : 220);
    if (horiz) moveH(Math.sign(d)); else moveV(Math.sign(d));
  }

  // ---------- info panel & backdrop ----------
  let infoToken = 0, bgTimer;
  function updateInfo() {
    const g = focusedGame();
    const token = ++infoToken;
    if (!g) return;
    titleEl.textContent = g.name;
    const cached = C.art.get(g.id);
    if (cached?.logo) { logoEl.src = cached.logo; logoEl.alt = g.name; logoEl.hidden = false; titleEl.hidden = true; }
    else { logoEl.hidden = true; titleEl.hidden = false; }

    const bits = [];
    const played = typeof timeAgo === 'function' ? timeAgo(g.lastPlayed) : null;
    bits.push(make('span', null, played ? `Last played ${played}` : 'Not played yet'));
    if (typeof SOURCE_LABEL !== 'undefined' && SOURCE_LABEL[g.source]) bits.push(make('span', `couch-chip ${g.source}`, SOURCE_LABEL[g.source]));
    if (state.favorites.has(g.id)) {
      const f = make('span', 'couch-chip fav');
      f.innerHTML = `${icon('star', SVG.star)}<span>Favorite</span>`;
      bits.push(f);
    }
    const mods = modsFor(g.id);
    if (mods.length) {
      const installed = mods.filter((m) => m.installedVersion).length;
      bits.push(make('span', 'couch-chip mods', `${mods.length} mod${mods.length > 1 ? 's' : ''}${installed ? `, ${installed} installed` : ''}`));
    }
    if (g.missing) bits.push(make('span', 'couch-chip warn', 'File missing'));
    metaEl.replaceChildren(...bits);
    renderHints();

    // Wait for focus to settle before swapping art, so fast scrolling stays smooth.
    clearTimeout(bgTimer);
    bgTimer = setTimeout(async () => {
      const art = cached || await resolveArt(g);
      if (token !== infoToken) return;
      setBackdrop(art);
      if (art.logo && !cached) { logoEl.src = art.logo; logoEl.alt = g.name; logoEl.hidden = false; titleEl.hidden = true; }
    }, cached ? 60 : 160);
  }

  async function resolveArt(g) {
    const [heroUrl, logo] = await Promise.all([firstLoading(heroUrls(g)), firstLoading(logoUrls(g))]);
    let art;
    if (heroUrl) art = { bg: `url("${heroUrl}")`, blurred: false, logo };
    else {
      const cover = await firstLoading(coverUrls(g));
      const h = typeof hue === 'function' ? hue(g.name) : 220;
      art = cover
        ? { bg: `url("${cover}")`, blurred: true, logo }
        : { bg: `linear-gradient(120deg, hsl(${h} 50% 22%), hsl(${(h + 60) % 360} 45% 10%))`, blurred: false, logo };
    }
    C.art.set(g.id, art);
    return art;
  }

  function setBackdrop(art) {
    const cur = bgLayers[bgActive];
    if (cur.dataset.bg === art.bg) return;
    bgActive = 1 - bgActive;
    const next = bgLayers[bgActive];
    next.style.backgroundImage = art.bg;
    next.dataset.bg = art.bg;
    next.classList.toggle('blurred', art.blurred);
    next.classList.add('on');
    cur.classList.remove('on');
  }

  // ---------- hints, glyphs, clock ----------
  const kbd = (k) => `<kbd>${k}</kbd>`;
  function hint(keys, text, action, cls = '') {
    const b = make('button', `couch-hint ${cls}`);
    b.type = 'button';
    b.innerHTML = `<span class="couch-hint-keys">${keys}</span><span>${text}</span>`;
    if (action) b.addEventListener('click', () => act(action));
    return b;
  }
  function renderPlay() {
    const g = focusedGame();
    const glyph = pad?.connected ? pad.glyph('a') : kbd('Enter');
    playEl.innerHTML = `<span class="couch-play-glyph">${glyph}</span><span>Play</span>`;
    playEl.disabled = !g;
  }
  function renderHints() {
    if (!root) return;
    const g = focusedGame();
    const fav = g && state.favorites.has(g.id);
    root.classList.toggle('has-pad', !!pad?.connected);
    root.classList.toggle('ps', pad?.style === 'playstation');
    if (pad?.connected) {
      hintsL.replaceChildren(
        hint(pad.glyph('dpad'), 'Move'),
        hint(pad.glyph('a'), 'Play', 'confirm'),
        hint(pad.glyph('y'), fav ? 'Unfavorite' : 'Favorite', 'favorite'),
        hint(pad.glyph('lb') + pad.glyph('rb'), 'Skip', null),
      );
      hintsR.replaceChildren(hint(pad.glyph('b'), 'Exit couch mode', 'back', 'exit'));
      padEl.innerHTML = `${icon('gamepad', SVG.pad)}<span>${pad.style === 'playstation' ? 'PlayStation' : 'Xbox'} controller</span>`;
      padEl.hidden = false;
    } else {
      hintsL.replaceChildren(
        hint(kbd('&larr;') + kbd('&uarr;') + kbd('&darr;') + kbd('&rarr;'), 'Move'),
        hint(kbd('Enter'), 'Play', 'confirm'),
        hint(kbd('F'), fav ? 'Unfavorite' : 'Favorite', 'favorite'),
      );
      hintsR.replaceChildren(hint(kbd('Esc'), 'Exit couch mode', 'back', 'exit'));
      padEl.hidden = true;
    }
    renderPlay();
  }

  let clockTimer;
  function tick() {
    clockEl.textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  // ---------- actions ----------
  async function toggleFav() {
    const g = focusedGame();
    if (!g) return;
    const wasFav = state.favorites.has(g.id);
    state.favorites = new Set(await lp.toggleList('favorites', g.id));
    toast(wasFav ? `Removed ${g.name} from favorites` : `Added ${g.name} to favorites`);
    render(); // updates the library and, through the hook, these rows
  }

  function act(action) {
    if (!C.open) return;
    const row = focusedRow();
    switch (action) {
      case 'left': return moveH(-1);
      case 'right': return moveH(1);
      case 'up': return moveV(-1);
      case 'down': return moveV(1);
      case 'tab-left': case 'page-left': return row && moveH(-Math.max(1, visibleCount(row) - 1));
      case 'tab-right': case 'page-right': return row && moveH(Math.max(1, visibleCount(row) - 1));
      case 'home': return row && moveH(-row.col);
      case 'end': return row && moveH(row.games.length - 1 - row.col);
      case 'confirm': { const g = focusedGame(); if (g) launch(g.id); return; }
      case 'favorite': return toggleFav();
      case 'back': return close();
    }
  }
  function visibleCount(row) {
    const t = row.track.children;
    const step = t[1] ? t[1].offsetLeft - t[0].offsetLeft : (t[0]?.offsetWidth || 1);
    return Math.max(1, Math.floor(row.track.parentElement.clientWidth / step));
  }

  // ---------- open / close ----------
  function open() {
    if (C.open) return;
    if (document.getElementById('modalBack')?.hidden === false) return; // finish the add/edit dialog first
    build();
    C.open = true;
    document.activeElement?.blur?.();
    document.body.classList.add('couch-open');
    root.hidden = false;
    pad?.pushContext('couch');
    lp.setFullscreen?.(true);
    root.classList.add('hide-cursor');
    if (C.dirty || !C.rows.length) rebuild();
    // start on the game selected in the library the first time
    if (!C.everOpened) {
      C.everOpened = true;
      const sel = state.selectedId;
      const ri = C.rows.findIndex((r) => r.games.some((g) => g.id === sel));
      if (ri >= 0) { C.r = ri; C.rows[ri].col = C.rows[ri].games.findIndex((g) => g.id === sel); }
    }
    renderHints();
    tick();
    clockTimer = setInterval(tick, 5000);
    requestAnimationFrame(() => { layout(false); updateInfo(); root.classList.add('show'); });
  }

  function close() {
    if (!C.open) return;
    C.open = false;
    root.classList.remove('show');
    document.body.classList.remove('couch-open');
    clearInterval(clockTimer);
    pad?.popContext('couch');
    lp.setFullscreen?.(false);
    // carry the focused game back to the library
    const g = focusedGame();
    if (g && typeof select === 'function' && state.list.some((x) => x.id === g.id)) select(g.id, true);
    setTimeout(() => { if (!C.open) root.hidden = true; }, reduceMotion.matches ? 0 : 260);
  }

  const toggle = () => (C.open ? close() : open());

  // ---------- input ----------
  if (pad) {
    for (const a of ['up', 'down', 'left', 'right', 'confirm', 'back', 'favorite', 'tab-left', 'tab-right', 'page-left', 'page-right']) {
      pad.on(a, () => act(a), 'couch');
    }
    pad.on('couch', toggle, '*');
    pad.onChange(() => { if (C.open) renderHints(); });
  }

  const KEYS = {
    ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
    Enter: 'confirm', ' ': 'confirm', Escape: 'back', Backspace: 'back',
    f: 'favorite', F: 'favorite', PageUp: 'tab-left', PageDown: 'tab-right', Home: 'home', End: 'end',
  };
  // Capture phase on window: runs before renderer.js's document listener, which never sees keys while couch is open.
  window.addEventListener('keydown', (e) => {
    if (!C.open) return;
    e.stopPropagation();
    const a = KEYS[e.key];
    if (!a || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    act(a);
  }, true);

  lp.onCouchToggle?.(toggle); // F11, forwarded by the main process

  // ---------- toolbar button ----------
  function addButton() {
    if (document.getElementById('couchBtn')) return;
    const b = make('button', 'btn ghost couch-toggle');
    b.id = 'couchBtn';
    b.type = 'button';
    b.title = 'Couch mode (F11, or View + Menu on a controller)';
    b.innerHTML = `${icon('tv', SVG.tv)}<span>Couch mode</span>`;
    b.addEventListener('click', open);
    const bar = document.getElementById('toolbar') || document.getElementById('titlebar');
    bar?.append(b);
  }
  addButton();

  // ---------- hooks from renderer.js ----------
  let refreshQueued = false;
  window.couch = {
    open, close, toggle,
    get isOpen() { return C.open; },
    act, // drive it directly (tests)
    libraryLoaded(lib) {
      C.dirty = true;
      if (!C.startChecked) {
        C.startChecked = true;
        if (lib?.settings?.couchOnStart) open();
      }
    },
    refresh() {
      C.dirty = true;
      if (!C.open || refreshQueued) return;
      refreshQueued = true;
      queueMicrotask(() => { refreshQueued = false; if (C.open) { rebuild(); renderHints(); } });
    },
  };
})();
