const $ = (s) => document.querySelector(s);
const lp = window.api;

const CDN = (appid) => `lpimg://steam/${appid}/`; // [perf] Steam CDN via the lpimg:// disk cache (lib/image-cache.js)
const SOURCE_LABEL = { steam: 'Steam', epic: 'Epic', custom: 'PC', shortcut: 'Shortcut', gog: 'GOG', ubisoft: 'Ubisoft', repo: 'Your game' };

const state = {
  games: [],
  favorites: new Set(),
  hidden: new Set(),
  filter: 'all',
  sort: 'recent',
  query: '',
  selectedId: null,
  list: [],
  mods: null, // null = not loaded yet
  modsRepo: '',
  modsError: '',
  modsLoading: false,
  modGame: '',
  modQuery: '',
  busyMods: new Set(),
  running: new Set(),
};

// ---------- helpers ----------
function timeAgo(ms) {
  if (!ms) return null;
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'just now';
  const units = [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
  for (const [sec, name] of units) {
    const n = Math.floor(s / sec);
    if (n >= 1) return `${n} ${name}${n > 1 ? 's' : ''} ago`;
  }
}
function fmtSize(b) {
  if (!b) return null;
  const gb = b / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(b / 1024))} KB`;
}
function fmtPlaytime(min) {
  if (!min) return null;
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} played`;
  const h = min / 60;
  const n = h < 10 ? Math.round(h * 10) / 10 : Math.round(h);
  return `${n.toLocaleString()} hour${n === 1 ? '' : 's'} played`;
}
function hue(str) {
  let h = 0;
  for (const c of str) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function coverUrls(g) {
  if (g.source === 'steam')
    return [g.art.cover, CDN(g.appid) + 'library_600x900.jpg', g.art.header, CDN(g.appid) + 'header.jpg'].filter(Boolean);
  return [g.art.cover].filter(Boolean);
}
function heroUrls(g) {
  return g.source === 'steam' ? [g.art.hero, CDN(g.appid) + 'library_hero.jpg'].filter(Boolean) : [];
}
function logoUrls(g) {
  return g.source === 'steam' ? [g.art.logo, CDN(g.appid) + 'logo.png'].filter(Boolean) : [];
}
function firstLoading(urls) {
  return new Promise((resolve) => {
    let i = 0;
    const next = () => {
      if (i >= urls.length) return resolve(null);
      const u = urls[i++];
      const im = new Image();
      im.onload = () => resolve(u);
      im.onerror = next;
      im.src = u;
    };
    next();
  });
}

let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.replaceChildren(icon(isError ? 'alert' : 'check', 16), el('span', null, msg));
  t.classList.toggle('error', isError);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

// ---------- data ----------
// [perf] instant startup: paint the cached library first, then apply the fresh scan in place
// (keyed grid update: no flicker, selection and scroll kept). Fresh scans pushed by main arrive
// through lp.onLibraryUpdated; results carry a scanId so the same scan is never applied twice.
let firstLoad = true;
async function load(keepSelection = true) {
  if (firstLoad && lp.getCachedLibrary) {
    firstLoad = false;
    const cached = await lp.getCachedLibrary().catch(() => null);
    if (cached && cached.games && cached.games.length) {
      applyLibrary(cached, keepSelection);
      // fresh already, or main will push the startup scan through onLibraryUpdated when it ends
      if (cached.cached === false || lp.onLibraryUpdated) return;
    }
  }
  if (!state.games.length) showLibrarySkeleton();
  document.body.classList.add('scanning');
  const lib = await lp.getLibrary();
  document.body.classList.remove('scanning');
  applyLibrary(lib, keepSelection);
}
function applyLibrary(lib, keepSelection = true) {
  if (!lib || !Array.isArray(lib.games)) return;
  if (lib.scanId && lib.scanId === state.scanId) return; // already applied
  state.scanId = lib.scanId || null;
  hideLibrarySkeleton();
  if (lib.settings) applyGridSize(lib.settings.gridSize);
  state.games = lib.games;
  state.favorites = new Set(lib.favorites);
  state.hidden = new Set(lib.hidden);
  if (lib.running) state.running = new Set(lib.running);
  if (!keepSelection) state.selectedId = null;
  if (!lib.cached && !lib.steamFound && !state.steamWarned) {
    state.steamWarned = true;
    toast('Steam wasn’t found. You can still add games manually.');
  }
  lpPruneCache($('#grid'), new Set(state.games.map((g) => g.id)));
  render();
  window.couch?.libraryLoaded(lib);
  if (state.games.length && !performance.getEntriesByName('lp-first-content').length) performance.mark('lp-first-content');
}
if (lp.onLibraryUpdated) lp.onLibraryUpdated((lib) => applyLibrary(lib));

function matches(g, filter) {
  if (filter === 'favorites') return state.favorites.has(g.id);
  return true;
}

const nameCollator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }); // [perf]
function computeList() {
  const q = state.query.trim().toLowerCase();
  const list = state.games.filter((g) => matches(g, state.filter) && (!q || g.name.toLowerCase().includes(q)));
  const byName = (a, b) => nameCollator.compare(a.name, b.name); // [perf] was localeCompare(…, options): built a collator per comparison
  if (state.sort === 'name') list.sort(byName);
  else if (state.sort === 'size') list.sort((a, b) => b.size - a.size || byName(a, b));
  else if (state.sort === 'playtime') list.sort((a, b) => (b.playtime || 0) - (a.playtime || 0) || byName(a, b));
  else list.sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0) || byName(a, b));
  return list;
}

const current = () => state.games.find((g) => g.id === state.selectedId);

// ---------- rendering ----------
function render() {
  window.couch?.refresh();
  for (const f of ['all', 'favorites']) {
    const n = state.games.filter((g) => matches(g, f)).length;
    document.querySelector(`[data-count="${f}"]`).textContent = n || '';
  }
  document.querySelector('[data-count="mods"]').textContent = state.mods?.length || '';
  ModsUI.updateBadge();
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.filter === state.filter));

  const modsMode = state.filter === 'mods';
  const settingsMode = state.filter === 'settings';
  const gamesMode = state.filter === 'games';
  $('#hero').hidden = $('#toolbar').hidden = $('#gridWrap').hidden = modsMode || settingsMode || gamesMode;
  $('#modsView').hidden = !modsMode;
  $('#settingsView').hidden = !settingsMode;
  $('#gamesView').hidden = !gamesMode;
  if (settingsMode) return renderSettings();
  if (gamesMode) return RepoGamesUI.render();
  if (modsMode) {
    if (!state.mods && !state.modsLoading) loadMods();
    renderMods();
    return;
  }

  state.list = computeList();
  if (!state.list.some((g) => g.id === state.selectedId)) state.selectedId = state.list[0]?.id ?? null;

  renderGrid();
  renderHero();
}

function makeFallback(g) {
  const f = el('div', 'fallback');
  const h = hue(g.name);
  f.style.background = `linear-gradient(160deg, hsl(${h} 45% 28%), hsl(${(h + 50) % 360} 50% 12%))`;
  if (g.icon) {
    const i = el('img');
    i.src = g.icon;
    f.append(i);
  }
  f.append(el('div', null, g.name));
  return f;
}

function makeCard(g) {
  const card = el('button', 'card');
  card.dataset.id = g.id;
  card.tabIndex = -1;
  if (g.id === state.selectedId) card.classList.add('selected');

  const art = el('div', 'card-art');
  const urls = coverUrls(g);
  const fallback = () => art.prepend(makeFallback(g));
  if (urls.length) {
    const img = el('img');
    // [perf] the first screenful loads eagerly: lazy images in a not-yet-shown window start ~60 ms late
    img.loading = eagerCards-- > 0 ? 'eager' : 'lazy';
    img.decoding = 'async';
    img.draggable = false;
    let i = 0;
    img.onerror = () => {
      if (++i < urls.length) img.src = urls[i];
      else { img.remove(); fallback(); }
    };
    img.src = urls[0];
    art.append(img);
  } else fallback();

  if (g.source !== 'steam') art.append(el('span', 'card-src', SOURCE_LABEL[g.source]));
  if (state.favorites.has(g.id)) {
    const fav = el('span', 'card-fav');
    fav.append(icon('star-filled', 14));
    art.append(fav);
  }
  if (state.running.has(g.id)) art.append(el('span', 'card-running', 'Running'));
  const play = el('span', 'card-play');
  play.append(icon('play', 20));
  play.dataset.tip = 'Play';
  play.addEventListener('click', (e) => { e.stopPropagation(); select(g.id); launch(g.id); });
  art.append(play);
  ModsUI.decorateCard(art, g);

  card.append(art, el('div', 'card-name', g.name));
  card.addEventListener('click', () => select(g.id));
  card.addEventListener('dblclick', () => launch(g.id));
  card.addEventListener('contextmenu', (e) => { e.preventDefault(); select(g.id); openCardMenu(g, e); });
  return card;
}

// [perf] a card is rebuilt only when something it shows changes. If makeCard() starts reading other
// state (e.g. a "running" set), add it here.
let eagerCards = 0;
// Everything makeCard reads besides the game object, so a card is rebuilt when any of it changes.
function cardSig(g) {
  const mods = window.ModsUI?.gameSummary?.(g.id);
  return JSON.stringify(g)
    + (state.favorites.has(g.id) ? '|fav' : '')
    + (state.running.has(g.id) ? '|run' : '')
    + (mods ? `|m${mods.installed || 0}u${mods.updates || 0}` : '');
}
function renderGrid() {
  const grid = $('#grid');
  // [perf] keyed update instead of replaceChildren(...map(makeCard)): keeps decoded images, scroll and focus
  eagerCards = 24;
  const nodes = lpReconcile(grid, state.list, (g) => g.id, cardSig, makeCard);
  for (const n of nodes) n.classList.toggle('selected', n.dataset.id === state.selectedId);
  $('#count').textContent = `${state.list.length} game${state.list.length === 1 ? '' : 's'}`;
  const empty = $('#empty');
  empty.hidden = state.list.length > 0;
  if (!state.list.length) {
    const clearSearch = () => { $('#search').value = ''; state.query = ''; render(); $('#search').focus(); };
    UI.emptyState(empty, state.query
      ? { icon: 'search', title: 'No matches', text: `No games match “${state.query}”.`, action: { label: 'Clear search', icon: 'x', onClick: clearSearch } }
      : state.filter === 'favorites'
        ? { icon: 'star', title: 'No favorites yet', text: 'Right-click a game and choose Add to favorites, or select it and press the star.', action: { label: 'Browse all games', icon: 'grid', onClick: () => { state.filter = 'all'; render(); } } }
        : { icon: 'gamepad', title: 'Your library is empty', text: 'Steam and Epic games show up automatically. Add anything else, like an .exe or a shortcut, by hand.', action: { label: 'Add a game', icon: 'plus', kind: 'primary', onClick: () => openModal(null) } });
  }
}

let heroToken = 0;
let heroArtKey = null; // [perf]
async function renderHero() {
  const g = current();
  // [perf] same game, same art: keep the hero image/logo as they are (no title/logo flicker on re-render),
  // and keep the token so a still-pending art load for it can finish
  const artKey = g ? JSON.stringify([g.id, g.name, g.art, g.source, g.appid]) : null;
  const sameArt = artKey !== null && artKey === heroArtKey;
  heroArtKey = artKey;
  const token = sameArt ? heroToken : ++heroToken;
  const bg = $('#heroBg'), logo = $('#heroLogo'), title = $('#heroTitle'), meta = $('#heroMeta');
  const disabled = !g;
  for (const b of ['#playBtn', '#detailsBtn', '#favBtn', '#folderBtn', '#moreBtn']) $(b).disabled = disabled;
  updatePlayBtn();

  $('#hero').classList.toggle('no-game', !g);
  if (!g) {
    title.textContent = !state.games.length ? 'Welcome to Launchpad' : state.filter === 'favorites' ? 'Favorites' : 'Library';
    title.hidden = false;
    logo.hidden = true;
    meta.replaceChildren();
    bg.style.backgroundImage = 'radial-gradient(120% 90% at 20% 0%, #23252b, #121316 70%)';
    bg.classList.remove('blurred');
    return;
  }

  title.textContent = g.name;
  if (!sameArt) {
    title.hidden = false;
    logo.hidden = true;
  }

  const pills = [el('span', `pill ${g.source}`, SOURCE_LABEL[g.source])];
  const played = timeAgo(g.lastPlayed);
  pills.push(el('span', null, played ? `Last played ${played}` : 'Never played'));
  const playtime = fmtPlaytime(g.playtime);
  if (playtime) pills.push(el('span', null, `· ${playtime}`));
  const size = fmtSize(g.size);
  if (size) pills.push(el('span', null, `· ${size}`));
  if (g.missing) pills.push(el('span', 'pill warn', 'File missing'));
  const modsPill = ModsUI.heroPill(g); // available / installed / updates for this game
  if (modsPill) pills.push(modsPill);
  meta.replaceChildren(...pills);

  const fav = state.favorites.has(g.id);
  $('#favBtn').replaceChildren(icon(fav ? 'star-filled' : 'star', 18));
  $('#favBtn').dataset.tip = fav ? 'Remove from favorites' : 'Add to favorites';
  $('#favBtn').setAttribute('aria-label', $('#favBtn').dataset.tip);
  $('#favBtn').setAttribute('aria-pressed', fav);
  $('#favBtn').classList.toggle('on', fav);
  $('#folderBtn').disabled = g.source === 'custom' && g.missing;

  // background art
  if (sameArt) return; // [perf]
  const [heroUrl, logoUrl] = await Promise.all([firstLoading(heroUrls(g)), firstLoading(logoUrls(g))]);
  if (token !== heroToken) return;
  if (heroUrl) {
    bg.style.backgroundImage = `url("${heroUrl}")`;
    bg.classList.remove('blurred');
  } else {
    const cover = await firstLoading(coverUrls(g));
    if (token !== heroToken) return;
    if (cover) {
      bg.style.backgroundImage = `url("${cover}")`;
    } else {
      const h = hue(g.name);
      bg.style.backgroundImage = `linear-gradient(120deg, hsl(${h} 50% 22%), hsl(${(h + 60) % 360} 45% 10%))`;
    }
    bg.classList.add('blurred');
  }
  if (logoUrl) {
    logo.src = logoUrl;
    logo.hidden = false;
    title.hidden = true;
  }
}

function select(id, scroll = false) {
  if (id === state.selectedId) return;
  state.selectedId = id;
  document.querySelectorAll('.card.selected').forEach((c) => c.classList.remove('selected'));
  const card = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
  if (card) {
    card.classList.add('selected');
    if (scroll) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  renderHero();
}

// ---------- actions ----------
let launching = false;
async function launch(id) {
  const g = state.games.find((x) => x.id === id);
  if (!g || launching) return;
  if (state.running.has(id)) return toast(`${g.name} is already running`);
  launching = true;
  setTimeout(() => (launching = false), 1500);
  toast(`Starting ${g.name}…`);
  const r = await lp.launch(id);
  if (!r.ok) return toast(`Couldn’t start ${g.name}. ${r.error || 'Check that it’s still installed.'}`, true);
  g.lastPlayed = r.lastPlayed;
  if (id === state.selectedId) renderHero();
}

async function toggleFavorite() {
  const g = current();
  if (!g) return;
  state.favorites = new Set(await lp.toggleList('favorites', g.id));
  render();
}

function openMoreMenu() {
  const g = current();
  if (!g) return;
  const items = [];
  if (g.source === 'steam') {
    items.push({ label: 'Open in Steam', icon: 'external-link', onSelect: () => lp.openSteam(g.id, 'library') });
    items.push({ label: 'Store page', icon: 'external-link', onSelect: () => lp.openSteam(g.id, 'store') });
  }
  if (g.source === 'custom') items.push({ label: 'Edit…', icon: 'edit', onSelect: () => openModal(g) });
  items.push({ label: 'Mods for this game', icon: 'puzzle', onSelect: () => showModsFor(g.id) });
  if (g.source === 'custom') items.push('sep', { label: 'Remove from Launchpad', icon: 'trash', danger: true, onSelect: () => removeGame(g) });
  const btn = $('#moreBtn');
  btn.setAttribute('aria-expanded', 'true');
  UI.openMenu(items, { anchor: btn }, { onClose: () => btn.setAttribute('aria-expanded', 'false') });
}

async function removeGame(g) {
  const ok = await confirmDialog({
    title: `Remove ${g.name}?`,
    message: 'It will disappear from Launchpad. The game itself and its files are not deleted.',
    confirmLabel: 'Remove',
    danger: true,
  });
  if (!ok) return;
  await lp.removeCustom(g.id);
  await load();
}

// ---------- running games ----------
// Shared by the library hero and the details page: a disabled "Running" state while the game is open.
function setPlayButton(b, running, enabled = true) {
  if (b.dataset.state !== (running ? 'running' : 'play')) {
    b.dataset.state = running ? 'running' : 'play';
    b.replaceChildren(...(running ? [el('span', 'run-dot'), el('span', null, 'Running')] : [icon('play', 18), el('span', null, 'Play')]));
  }
  b.classList.toggle('running', running);
  b.disabled = running || !enabled;
  if (running) b.dataset.tip = 'Already running'; else delete b.dataset.tip;
}
function updatePlayBtn() {
  const g = current();
  setPlayButton($('#playBtn'), !!g && state.running.has(g.id), !!g);
}

lp.onRunning?.((ids) => {
  state.running = new Set(ids);
  document.querySelectorAll('#grid .card').forEach((card) => {
    const on = state.running.has(card.dataset.id);
    const badge = card.querySelector('.card-running');
    if (on && !badge) card.querySelector('.card-art')?.append(el('span', 'card-running', 'Running'));
    else if (!on && badge) badge.remove();
  });
  updatePlayBtn();
  window.gamePage?.syncRunning();
  window.couch?.syncRunning?.();
});

lp.onGameUpdate?.((u) => {
  const g = state.games.find((x) => x.id === u.id);
  if (!g) return;
  if (u.playtime != null) g.playtime = u.playtime;
  if (u.lastPlayed) g.lastPlayed = u.lastPlayed;
  if (state.filter !== 'mods' && (state.sort === 'recent' || state.sort === 'playtime')) render();
  else if (u.id === state.selectedId) renderHero();
});

// ---------- mods ----------
async function loadMods(showToast = false) {
  state.modsLoading = true;
  state.modsError = '';
  if (state.filter === 'mods') renderMods();
  const r = await lp.getMods();
  state.modsLoading = false;
  state.modsRepo = r.repo || state.modsRepo;
  ModsUI.onModsLoaded(r);
  if (r.ok) {
    state.mods = r.mods;
    if (showToast) toast(`Found ${r.mods.length} mod${r.mods.length === 1 ? '' : 's'}`);
  } else {
    state.modsError = r.error;
    if (!state.mods) state.mods = [];
  }
  render();
}

function showModsFor(gameId) {
  state.modGame = gameId;
  state.modQuery = '';
  $('#modSearch').value = '';
  state.filter = 'mods';
  render();
}

function modMatchesQuery(m, q) {
  return !q || [m.name, m.description, m.gameName, m.category, m.author, ...(m.tags || [])].join(' ').toLowerCase().includes(q);
}

function renderModGameOptions() {
  const sel = $('#modGame');
  const games = new Map();
  for (const m of state.mods || []) if (!m.broken) games.set(m.gameId || `name:${m.gameName}`, m.gameName);
  for (const [id, name] of ModsUI.extraGames()) if (!games.has(id)) games.set(id, name);
  const opts = [['', 'All games'], ...[...games].sort((a, b) => a[1].localeCompare(b[1]))];
  if (state.modGame && !games.has(state.modGame)) {
    const g = state.games.find((x) => x.id === state.modGame);
    opts.push([state.modGame, g ? g.name : state.modGame]);
  }
  sel.replaceChildren(...opts.map(([v, label]) => { const o = el('option', null, label); o.value = v; return o; }));
  sel.value = state.modGame;
}

function renderMods() {
  const repoUrl = `https://github.com/${state.modsRepo || 'jasoncodings-bit/LauncherAppMods'}`;
  const sub = $('#modsSub');
  sub.replaceChildren(document.createTextNode('From '));
  const a = el('a', null, repoUrl.replace('https://github.com/', ''));
  a.href = '#';
  a.className = 'link';
  a.addEventListener('click', (e) => { e.preventDefault(); lp.openUrl(repoUrl); });
  sub.append(a);

  renderModGameOptions();
  $('#modsRefresh').disabled = state.modsLoading;
  if (ModsUI.renderTab()) return; // Installed tab

  const q = state.modQuery.trim().toLowerCase();
  const list = (state.mods || [])
    .filter((m) => !state.modGame || (m.gameId || `name:${m.gameName}`) === state.modGame)
    .filter((m) => modMatchesQuery(m, q))
    .sort((x, y) => (!!y.gameId - !!x.gameId) || x.gameName.localeCompare(y.gameName) || x.name.localeCompare(y.name));

  const skeleton = state.modsLoading && !state.mods;
  $('#modsGrid').replaceChildren(...(skeleton ? modSkeletonCards() : list.map(makeModCard)));
  const empty = $('#modsEmpty');
  empty.hidden = list.length > 0 || skeleton;
  if (empty.hidden) return;
  const refresh = { label: 'Try again', icon: 'refresh', onClick: () => loadMods(true) };
  if (state.modsError) UI.emptyState(empty, { icon: 'alert', tone: 'error', title: 'Couldn’t load mods', text: state.modsError, action: refresh });
  else if (!state.mods?.length) UI.emptyState(empty, { icon: 'puzzle', title: 'No mods yet', text: 'The mod repository is empty. Add a folder with a mod.json to it, then refresh.', action: { ...refresh, label: 'Refresh' } });
  else if (state.modGame && !q) UI.emptyState(empty, { icon: 'puzzle', title: 'No mods for this game yet', text: 'Check back later, or browse mods for your other games.', action: { label: 'Show all mods', icon: 'grid', onClick: () => { state.modGame = ''; renderMods(); } } });
  else UI.emptyState(empty, { icon: 'search', title: 'No matches', text: 'No mods match your search.', action: { label: 'Clear search', icon: 'x', onClick: () => { $('#modSearch').value = ''; state.modQuery = ''; renderMods(); } } });
}

function makeModCard(m) {
  const card = el('div', 'mod-card');
  const game = state.games.find((g) => g.id === m.gameId);
  card.addEventListener('click', (e) => { if (!e.target.closest('button, a')) ModsUI.openDetails(m.id); });

  // thumbnail: the mod's own image, else the game's art
  const thumb = el('div', 'mod-thumb');
  const urls = [lpImg(m.imageUrl) /* [perf] via lpimg:// cache */, ...(game ? [...heroUrls(game), ...coverUrls(game)] : [])].filter(Boolean);
  const fallback = () => thumb.prepend(makeFallback({ name: m.name, icon: game?.icon }));
  if (urls.length) {
    const img = el('img');
    img.loading = 'lazy';
    let i = 0;
    img.onerror = () => { if (++i < urls.length) img.src = urls[i]; else { img.remove(); fallback(); } };
    img.src = urls[0];
    thumb.append(img);
  } else fallback();
  if (m.category) thumb.append(el('span', 'mod-cat', m.category));
  if (m.installedVersion) {
    const update = m.version && m.installedVersion !== m.version;
    thumb.append(el('span', `mod-installed-badge${m.disabled ? ' off' : update ? ' update' : ''}`, m.disabled ? 'Disabled' : update ? 'Update available' : 'Installed'));
  }

  const body = el('div', 'mod-body');

  // what the mod is for
  const forRow = el('div', 'mod-for');
  const forBtn = el('button');
  forBtn.type = 'button';
  if (game) {
    const cov = coverUrls(game)[0];
    if (cov) { const ci = el('img'); ci.src = cov; ci.onerror = () => ci.remove(); forBtn.append(ci); }
    forBtn.dataset.tip = `Go to ${game.name}`;
    forBtn.addEventListener('click', () => { state.filter = 'all'; state.query = ''; $('#search').value = ''; state.selectedId = game.id; render(); select(game.id, true); });
  }
  forBtn.append(document.createTextNode('For '), el('b', null, m.gameName));
  forRow.append(forBtn);
  if (!m.broken) forRow.append(el('span', game ? 'ok' : 'no', game ? '· Game installed' : '· Game not installed'));

  const h = el('h3', null, m.name);
  if (m.version) h.append(el('small', null, `v${m.version}`));
  body.append(forRow, h);
  if (m.description) body.append(el('p', 'mod-desc', m.description));

  const meta = el('div', 'mod-meta');
  if (m.author) meta.append(el('span', null, `by ${m.author}`));
  for (const t of m.tags || []) meta.append(el('span', null, `#${t}`));
  if (m.needsBepInEx) {
    meta.append(m.bepinexReady
      ? el('span', 'ok', 'BepInEx ready')
      : el('span', 'req', game ? 'Needs BepInEx: sets up automatically' : 'Needs BepInEx'));
  }
  if (m.requires && !/^\s*bepinex[\s\d.x]*$/i.test(m.requires)) meta.append(el('span', 'req', `Requires: ${m.requires}`));
  if (m.files?.length) meta.append(el('span', null, `${m.files.length} file${m.files.length > 1 ? 's' : ''}${m.installPath ? ` → ${m.installPath}/` : ''}`));
  if (meta.childElementCount) body.append(meta);
  if (m.error) body.append(el('div', 'mod-err', m.error));

  // actions
  const actions = el('div', 'mod-actions');
  const busy = state.busyMods.has(m.id);
  const btn = (label, cls, fn, disabled, ico) => {
    const b = el('button', `btn small ${cls}`);
    b.type = 'button';
    if (busy && /…$/.test(label)) b.append(el('span', 'spinner'));
    else if (ico) b.append(icon(ico, 15));
    b.append(el('span', null, label));
    b.disabled = !!disabled || busy;
    b.addEventListener('click', fn);
    actions.append(b);
  };
  if (!m.broken) {
    const outdated = m.installedVersion && m.version && m.installedVersion !== m.version;
    if (!m.installedVersion) btn(busy ? (m.needsBepInEx && !m.bepinexReady ? 'Setting up BepInEx…' : 'Installing…') : 'Install', 'primary', () => modAction(m, 'install'), !game || m.error, 'download');
    else if (outdated) btn(busy ? 'Updating…' : `Update to v${m.version}`, 'primary', () => modAction(m, 'install'), !game || m.error, 'download');
    if (m.installedVersion) btn(busy && !outdated ? 'Removing…' : 'Uninstall', 'secondary danger', () => modAction(m, 'uninstall'), false, 'trash');
    if (m.link) btn('Website', 'secondary', () => lp.openUrl(m.link), false, 'external-link');
  }
  if (m.pageUrl) btn('View on GitHub', 'secondary', () => lp.openUrl(m.pageUrl), false, 'external-link');
  body.append(actions);

  card.append(thumb, body);
  return card;
}

async function modAction(m, kind) {
  if (kind === 'uninstall' && !(await confirmDialog({
    title: `Uninstall ${m.name}?`,
    message: `Its files will be removed from ${m.gameName}. You can reinstall it any time.`,
    confirmLabel: 'Uninstall',
    danger: true,
  }))) return;
  state.busyMods.add(m.id);
  renderMods();
  const r = kind === 'install' ? await lp.installMod(m.id) : await lp.uninstallMod(m.id);
  state.busyMods.delete(m.id);
  if (r.ok) {
    state.mods = r.mods;
    ModsUI.refreshInstalled();
    toast(kind === 'uninstall' ? `${m.name} uninstalled`
      : r.bepinex ? `BepInEx set up and ${m.name} installed for ${m.gameName}`
      : `${m.name} installed for ${m.gameName}`);
  } else {
    toast(r.error, true);
  }
  render();
}

$('#modSearch').addEventListener('input', (e) => { state.modQuery = e.target.value; renderMods(); });
$('#modGame').addEventListener('change', (e) => { state.modGame = e.target.value; renderMods(); });
$('#modsRefresh').addEventListener('click', () => loadMods(true));

// ---------- add / edit modal ----------
let editing = null;
function setCover(path, url) {
  editing.cover = path || '';
  const p = $('#coverPreview');
  p.style.backgroundImage = url ? `url("${url}")` : '';
  p.classList.toggle('has-img', !!url);
  $('#clearCover').hidden = !url;
}

async function openModal(game) {
  if (game) {
    editing = { id: game.id, name: game.name, path: game.exePath, args: game.args, cover: game.coverPath };
  } else {
    const picked = await lp.pickFile('game');
    if (!picked) return;
    editing = { id: null, name: picked.name, path: picked.path, args: '', cover: '' };
  }
  $('#modalTitle').textContent = game ? 'Edit game' : 'Add a game';
  $('#fName').value = editing.name;
  $('#fPath').value = editing.path;
  $('#fArgs').value = editing.args || '';
  setCover(editing.cover, game?.art.cover);
  $('#modalBack').hidden = false;
  modalFocus = document.activeElement;
  // the dialog owns the keyboard and controller until it closes
  releaseModal = (() => {
    const keys = UI.ownKeys((e) => { if (e.key === 'Escape') { e.preventDefault(); closeModal(); } });
    const pad = UI.padScope('modal', { back: closeModal });
    return () => { keys(); pad(); };
  })();
  $('#fName').focus();
  $('#fName').select();
}
let releaseModal = null, modalFocus = null;
function closeModal() {
  if ($('#modalBack').hidden) return;
  $('#modalBack').hidden = true;
  editing = null;
  releaseModal?.();
  releaseModal = null;
  modalFocus?.focus?.({ preventScroll: true });
}

$('#browsePath').addEventListener('click', async () => {
  const p = await lp.pickFile('game');
  if (!p) return;
  editing.path = p.path;
  $('#fPath').value = p.path;
  if (!$('#fName').value.trim()) $('#fName').value = p.name;
});
$('#coverPreview').addEventListener('click', async () => {
  const p = await lp.pickFile('image');
  if (p) setCover(p.path, p.url);
});
$('#clearCover').addEventListener('click', () => setCover('', null));
$('#cancelModal').addEventListener('click', closeModal);
$('#modalBack').addEventListener('mousedown', (e) => { if (e.target.id === 'modalBack') closeModal(); });
$('#modal').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = await lp.saveCustom({
    id: editing.id,
    name: $('#fName').value.trim() || 'Untitled',
    path: editing.path,
    args: $('#fArgs').value.trim(),
    cover: editing.cover,
  });
  const wasNew = !editing.id;
  closeModal();
  state.selectedId = id;
  await load();
  toast(wasNew ? 'Game added' : 'Changes saved');
});

// ---------- wiring ----------
document.querySelectorAll('.nav-item').forEach((b) =>
  b.addEventListener('click', () => { state.filter = b.dataset.filter; render(); })
);
$('#search').addEventListener('input', (e) => { state.query = e.target.value; render(); });
$('#sort').addEventListener('change', (e) => { state.sort = e.target.value; render(); });
$('#playBtn').addEventListener('click', () => state.selectedId && launch(state.selectedId));
$('#detailsBtn').addEventListener('click', () => state.selectedId && window.gamePage?.open(state.selectedId));
$('#favBtn').addEventListener('click', toggleFavorite);
$('#folderBtn').addEventListener('click', () => state.selectedId && lp.openFolder(state.selectedId));
$('#moreBtn').addEventListener('click', openMoreMenu);
$('#addGame').addEventListener('click', () => openModal(null));
// Rescan: refresh the games, then the installed-mod counts that hang off them.
async function rescan() {
  await load();
  await ModsUI.refreshInstalled();
  toast('Library rescanned');
}
$('#refresh').addEventListener('click', rescan);

// ---------- keyboard & controller navigation ----------
function columns() {
  const cards = $('#grid').children;
  if (!cards.length) return 1;
  const top = cards[0].offsetTop;
  let n = 0;
  for (const c of cards) { if (c.offsetTop !== top) break; n++; }
  return n || 1;
}
function move(dx, dy) {
  if (!state.list.length) return;
  const i = Math.max(0, state.list.findIndex((g) => g.id === state.selectedId));
  const next = Math.min(state.list.length - 1, Math.max(0, i + dx + dy * columns()));
  select(state.list[next].id, true);
}
const FILTERS = ['all', 'favorites', 'games', 'mods'];
function cycleFilter(d) {
  const i = Math.max(0, FILTERS.indexOf(state.filter));
  state.filter = FILTERS[(i + d + FILTERS.length) % FILTERS.length];
  render();
}

// Library keyboard shortcuts. Overlays (menus, dialogs, the add/edit modal, the mod drawer, the
// details page, couch mode) take the keyboard while open, so this only runs on the main views.
const isTyping = (a) => !!a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable);
const onLibrarySurface = (a) => !a || a === document.body || a === $('#main') || !!a.closest?.('#grid, #gridWrap');
const NAV_KEYS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || (window.gamepad && window.gamepad.context !== 'library')) return;
  if (state.filter === 'settings') return;
  const a = document.activeElement;
  const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
  if (state.filter === 'games') {
    if (a === $('#gameSearch') && e.key === 'Escape') { RepoGamesUI.clearSearch(); $('#gameSearch').blur(); }
    else if (!isTyping(a) && plain && e.key.length === 1 && e.key !== ' ') $('#gameSearch').focus();
    return;
  }
  if (state.filter === 'mods') {
    const typing = a === $('#modSearch');
    if (typing && e.key === 'Escape') { $('#modSearch').value = ''; state.modQuery = ''; renderMods(); $('#modSearch').blur(); }
    else if (!isTyping(a) && plain && e.key.length === 1 && e.key !== ' ') $('#modSearch').focus();
    return;
  }
  if (a === $('#search')) {
    if (e.key === 'Escape') { $('#search').value = ''; state.query = ''; render(); $('#search').blur(); }
    else if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); $('#search').blur(); if (e.key === 'Enter' && state.list.length === 1) launch(state.list[0].id); }
    return;
  }
  if (isTyping(a)) return;
  // a focused control (button, switch, dropdown, radio) keeps Enter, Space and the arrows for itself
  const onControl = !onLibrarySurface(a);
  if (NAV_KEYS[e.key]) {
    if (onControl && a.closest('[role="radiogroup"], [role="tablist"], .dropdown')) return;
    e.preventDefault();
    if (onControl) a.blur();
    move(...NAV_KEYS[e.key]);
  }
  else if (e.key === 'Enter') { if (!onControl) { e.preventDefault(); state.selectedId && launch(state.selectedId); } }
  else if ((e.ctrlKey && e.key === 'f') || (plain && e.key === '/')) { e.preventDefault(); $('#search').focus(); }
  else if (plain && e.key.length === 1 && e.key !== ' ') $('#search').focus();
});

// Controller input comes from the shared poller in gamepad.js. 'library' is its base context;
// every overlay pushes its own context, so these only fire on the main views.
// D-pad/stick move, A plays, X opens details, Y favorites, LB/RB switch views.
function pollGamepad() {
  const gp = window.gamepad;
  if (!gp) return;
  const inLibrary = (fn) => () => { if (!['mods', 'settings', 'games'].includes(state.filter)) fn(); };
  gp.on('left', inLibrary(() => move(-1, 0)));
  gp.on('right', inLibrary(() => move(1, 0)));
  gp.on('up', inLibrary(() => move(0, -1)));
  gp.on('down', inLibrary(() => move(0, 1)));
  gp.on('confirm', inLibrary(() => state.selectedId && launch(state.selectedId)));
  gp.on('secondary', inLibrary(() => state.selectedId && window.gamePage?.open(state.selectedId)));
  gp.on('favorite', inLibrary(toggleFavorite));
  gp.on('tab-left', () => cycleFilter(-1));
  gp.on('tab-right', () => cycleFilter(1));
}
pollGamepad();

// Start once every script is in: the cached library can arrive before later <script> tags
// (mods-manager.js, settings.js, couch.js…) have run, and render() uses them.
const startApp = () => load().then(() => loadMods());
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startApp, { once: true });
else startApp();
