// App shell and library: loading the library, navigation between views, the game grid and list,
// the selected-game hero and the add/edit game dialog.
// Views other than the library register themselves with registerView() (see mods-browse.js,
// repo-games.js, settings.js, home.js, stats.js); boot.js starts the app once every script is loaded.
const $ = (s) => document.querySelector(s);
const lp = window.api;

const CDN = (appid) => `lpimg://steam/${appid}/`; // Steam CDN through the lpimg:// disk cache (lib/image-cache.js)
const SOURCE_LABEL = { steam: 'Steam', epic: 'Epic Games', gog: 'GOG', ubisoft: 'Ubisoft Connect', shortcut: 'Steam shortcut', repo: 'Catalog', custom: 'Added manually' };
const SOURCE_SHORT = { steam: 'Steam', epic: 'Epic', gog: 'GOG', ubisoft: 'Ubisoft', shortcut: 'Shortcut', repo: 'Catalog', custom: 'Manual' };

const state = {
  games: [],
  favorites: new Set(),
  hidden: new Set(),
  collections: [],
  filter: 'home', // nav key: a library filter (all, favorites, hidden, collection:<id>) or a registered view
  source: '',
  sort: 'recent',
  layout: 'grid',
  query: '',
  selectedId: null,
  list: [],
  settings: {},
  mods: null, // null = not loaded yet
  modsRepo: '',
  modsError: '',
  modsLoading: false,
  modGame: '',
  modQuery: '',
  busyMods: new Set(),
  running: new Set(),
  runningSince: new Map(), // id -> ms the current session started
};

// ---------- formatting ----------
const DAY = 86400000;
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function fmtDate(ms) {
  const d = new Date(ms);
  const opts = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}
// Relative under a week ("3 hours ago", "yesterday"), a date after that. Lowercase: callers embed it.
function timeAgo(ms) {
  if (!ms) return null;
  const now = Date.now();
  const diff = now - ms;
  if (diff < 60000) return 'just now';
  if (diff < 3600000) return `${plural(Math.floor(diff / 60000), 'minute')} ago`;
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  if (ms >= midnight) return `${plural(Math.floor(diff / 3600000), 'hour')} ago`;
  if (ms >= midnight - DAY) return 'yesterday';
  if (diff < 7 * DAY) return `${Math.ceil((midnight - ms) / DAY)} days ago`;
  return fmtDate(ms);
}
function fmtSize(b) {
  if (!b) return null;
  const gb = b / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(b / 1024))} KB`;
}
function fmtDuration(min) {
  if (!min) return null;
  if (min < 60) return plural(min, 'minute');
  const h = min / 60;
  const n = h < 10 ? Math.round(h * 10) / 10 : Math.round(h);
  return `${n.toLocaleString()} hour${n === 1 ? '' : 's'}`;
}
const fmtPlaytime = (min) => (min ? `${fmtDuration(min)} played` : null);

// Local midnight of the day containing ms.
const startOfDay = (ms) => new Date(ms).setHours(0, 0, 0, 0);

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

// ---------- art ----------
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
// Landscape art (Steam header, else the hero): for shelves and wide cards.
function headerUrls(g) {
  return g.source === 'steam' ? [g.art.header, CDN(g.appid) + 'header.jpg', ...heroUrls(g)].filter(Boolean) : [];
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
// <img> that walks a list of URLs and falls back to fallback() when none load.
function artImg(urls, fallback, { eager = false } = {}) {
  const img = el('img');
  img.alt = '';
  img.decoding = 'async';
  img.draggable = false;
  img.loading = eager ? 'eager' : 'lazy';
  let i = 0;
  img.onerror = () => {
    if (++i < urls.length) img.src = urls[i];
    else { img.remove(); fallback?.(); }
  };
  img.src = urls[0];
  return img;
}
function makeFallback(g) {
  const f = el('div', 'fallback');
  const h = hue(g.name);
  f.style.setProperty('--fh', h);
  if (g.icon) {
    const i = el('img');
    i.alt = '';
    i.src = g.icon;
    f.append(i);
  }
  f.append(el('div', 'fallback-name', g.name));
  return f;
}

let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.replaceChildren(icon(isError ? 'alert' : 'check', 16), el('span', null, msg));
  t.classList.toggle('error', isError);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), isError ? 4200 : 2600);
}

// ---------- views ----------
// registerView(name, { el, render(), onKey?(event) }): a page reachable from the sidebar (data-filter=name).
const views = new Map();
function registerView(name, def) { views.set(name, def); }
const COLLECTION_PREFIX = 'collection:';
const isLibraryFilter = (f) => f === 'all' || f === 'favorites' || f === 'hidden' || (typeof f === 'string' && f.startsWith(COLLECTION_PREFIX));
const collectionById = (id) => state.collections.find((c) => c.id === id);
// The collection a filter key points at, or null for any other filter.
const filterCollection = (f) => (typeof f === 'string' && f.startsWith(COLLECTION_PREFIX) ? collectionById(f.slice(COLLECTION_PREFIX.length)) || null : null);
const gameById = (id) => state.games.find((g) => g.id === id);

function navigate(filter) {
  if (window.gamePage?.isOpen()) window.gamePage.close();
  if (filter !== state.filter) {
    state.filter = filter;
    const view = views.get(filter);
    if (view?.el) view.el.scrollTop = 0;
  }
  render();
}

// ---------- data ----------
// The cached library paints first; the fresh scan main pushes through onLibraryUpdated replaces it in
// place (keyed update: no flicker, selection and scroll kept). A scanId is never applied twice.
let firstLoad = true;
async function load(keepSelection = true) {
  if (firstLoad && lp.getCachedLibrary) {
    firstLoad = false;
    const cached = await lp.getCachedLibrary().catch(() => null);
    if (cached && cached.games && cached.games.length) {
      applyLibrary(cached, keepSelection);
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
  if (lib.scanId && lib.scanId === state.scanId) return;
  state.scanId = lib.scanId || null;
  hideLibrarySkeleton();
  if (lib.settings) applySettings(lib.settings);
  state.games = lib.games;
  state.favorites = new Set(lib.favorites);
  state.hidden = new Set(lib.hidden);
  if (Array.isArray(lib.collections)) state.collections = lib.collections;
  if (lib.running) state.running = new Set(lib.running);
  if (Array.isArray(lib.runningDetails)) state.runningSince = new Map(lib.runningDetails.map((r) => [r.id, r.since]));
  if (!keepSelection) state.selectedId = null;
  if (!lib.cached && !lib.steamFound && !state.steamWarned) {
    state.steamWarned = true;
    toast('Steam wasn’t found. Add games manually or choose the Steam folder in Settings.');
  }
  lpPruneCache($('#grid'), new Set(state.games.map((g) => g.id)));
  lpPruneCache($('#list'), new Set(state.games.map((g) => g.id)));
  renderSourceOptions();
  render();
  window.couch?.libraryLoaded(lib);
  window.NowPlaying?.sync();
  if (state.games.length && !performance.getEntriesByName('lp-first-content').length) performance.mark('lp-first-content');
}
if (lp.onLibraryUpdated) lp.onLibraryUpdated((lib) => applyLibrary(lib));

function applySettings(s) {
  state.settings = s;
  applyGridSize(s.gridSize);
  applyLayout(s.libraryView);
  if (typeof s.sourceFilter === 'string') state.source = s.sourceFilter;
  if (s.accent && s.accent !== Theme.current) Theme.apply(s.accent);
}

// A predicate for one library filter; build it once per render, not per game.
function filterMatcher(filter) {
  if (filter === 'hidden') return (g) => state.hidden.has(g.id);
  if (filter === 'favorites') return (g) => !state.hidden.has(g.id) && state.favorites.has(g.id);
  if (filter.startsWith(COLLECTION_PREFIX)) {
    const ids = new Set(filterCollection(filter)?.games || []);
    return (g) => !state.hidden.has(g.id) && ids.has(g.id);
  }
  return (g) => !state.hidden.has(g.id);
}
const visibleGames = () => state.games.filter((g) => !state.hidden.has(g.id));

const nameCollator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
function computeList() {
  const q = state.query.trim().toLowerCase();
  const inView = filterMatcher(state.filter);
  const list = state.games.filter((g) => inView(g) && (!state.source || g.source === state.source) && (!q || g.name.toLowerCase().includes(q)));
  const byName = (a, b) => nameCollator.compare(a.name, b.name);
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
  if (!isLibraryFilter(state.filter) && !views.has(state.filter)) state.filter = 'all';
  if (state.filter.startsWith(COLLECTION_PREFIX) && !filterCollection(state.filter)) state.filter = 'all';
  renderNav();

  const library = isLibraryFilter(state.filter);
  $('#libraryView').hidden = !library;
  for (const [name, v] of views) v.el.hidden = name !== state.filter;
  if (!library) return views.get(state.filter).render();

  state.list = computeList();
  if (!state.list.some((g) => g.id === state.selectedId)) state.selectedId = state.list[0]?.id ?? null;
  renderItems();
  renderHero();
}

function renderNav() {
  const counts = { all: 0, favorites: 0, hidden: state.hidden.size };
  for (const g of state.games) {
    if (state.hidden.has(g.id)) continue;
    counts.all++;
    if (state.favorites.has(g.id)) counts.favorites++;
  }
  for (const [k, n] of Object.entries(counts)) {
    const b = document.querySelector(`[data-count="${k}"]`);
    if (b) b.textContent = n || '';
  }
  const hiddenNav = document.querySelector('.nav-item[data-filter="hidden"]');
  hiddenNav.hidden = !state.hidden.size && state.filter !== 'hidden';
  const modsCount = document.querySelector('[data-count="mods"]');
  if (modsCount) modsCount.textContent = state.mods?.length || '';
  window.ModsUI?.updateBadge();
  window.Collections?.renderNav();
  document.querySelectorAll('#sidebar .nav-item').forEach((b) => {
    const on = b.dataset.filter === state.filter;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}

function sourceBadge(g) {
  return g.source === 'steam' ? null : el('span', 'card-src', SOURCE_SHORT[g.source] || g.source);
}

// Games can be dragged onto sidebar targets (collections.js reads GAME_DRAG_TYPE on drop).
const GAME_DRAG_TYPE = 'application/x-launchpad-game';
function makeDraggable(node, g) {
  node.draggable = true;
  node.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData(GAME_DRAG_TYPE, g.id);
    e.dataTransfer.setData('text/plain', g.name);
    e.dataTransfer.effectAllowed = 'copyLink';
    document.body.classList.add('dragging-game');
  });
  node.addEventListener('dragend', () => document.body.classList.remove('dragging-game'));
}

function makeCard(g) {
  const card = el('button', 'card');
  card.type = 'button';
  card.dataset.id = g.id;
  card.tabIndex = -1;
  card.setAttribute('aria-label', g.name);
  if (g.id === state.selectedId) card.classList.add('selected');

  const art = el('div', 'card-art');
  const urls = coverUrls(g);
  const fallback = () => art.prepend(makeFallback(g));
  if (urls.length) art.append(artImg(urls, fallback, { eager: eagerCards-- > 0 }));
  else fallback();

  const src = sourceBadge(g);
  if (src) art.append(src);
  if (state.favorites.has(g.id)) {
    const fav = el('span', 'card-fav');
    fav.append(icon('star-filled', 13));
    art.append(fav);
  }
  if (state.running.has(g.id)) art.append(el('span', 'card-running', 'Playing'));
  const play = el('span', 'card-play');
  play.append(icon('play', 20));
  play.setAttribute('aria-hidden', 'true');
  play.addEventListener('click', (e) => { e.stopPropagation(); select(g.id); launch(g.id); });
  art.append(play);
  window.ModsUI?.decorateCard(art, g);

  card.append(art, el('div', 'card-name', g.name));
  makeDraggable(card, g);
  card.addEventListener('click', () => select(g.id));
  card.addEventListener('dblclick', () => launch(g.id));
  card.addEventListener('contextmenu', (e) => { e.preventDefault(); select(g.id); openCardMenu(g, e); });
  return card;
}

// Everything a card or row shows besides the game object, so it is rebuilt when any of it changes.
let eagerCards = 0;
function itemSig(g) {
  const mods = window.ModsUI?.gameSummary?.(g.id);
  return JSON.stringify(g)
    + (state.favorites.has(g.id) ? '|fav' : '')
    + (state.running.has(g.id) ? '|run' : '')
    + (mods ? `|m${mods.installed || 0}u${mods.updates || 0}` : '');
}

const LIST_COLUMNS = [
  { key: 'name', label: 'Name', sort: 'name' },
  { key: 'source', label: 'Source' },
  { key: 'playtime', label: 'Play time', sort: 'playtime' },
  { key: 'recent', label: 'Last played', sort: 'recent' },
  { key: 'size', label: 'Size', sort: 'size' },
];
function makeRow(g) {
  const row = el('div', 'lrow');
  row.dataset.id = g.id;
  row.setAttribute('role', 'row');
  row.tabIndex = -1;
  if (g.id === state.selectedId) row.classList.add('selected');

  const name = el('div', 'lcell lname');
  name.setAttribute('role', 'gridcell');
  const thumb = el('div', 'lthumb');
  const urls = coverUrls(g);
  const fallback = () => { thumb.classList.add('empty'); thumb.style.setProperty('--fh', hue(g.name)); };
  if (urls.length) thumb.append(artImg(urls, fallback)); else fallback();
  const title = el('span', 'ltitle', g.name);
  name.append(thumb, title);
  if (state.favorites.has(g.id)) { const s = el('span', 'lfav'); s.append(icon('star-filled', 12)); name.append(s); }
  if (state.running.has(g.id)) name.append(el('span', 'lrunning', 'Playing'));
  if (g.missing) name.append(el('span', 'badge danger', 'Missing'));

  const cell = (text, cls = '') => { const c = el('div', `lcell ${cls}`.trim(), text); c.setAttribute('role', 'gridcell'); return c; };
  row.append(
    name,
    cell(SOURCE_LABEL[g.source] || g.source, 'lsource'),
    cell(fmtDuration(g.playtime) || '—', 'lnum'),
    cell(g.lastPlayed ? cap(timeAgo(g.lastPlayed)) : 'Never', 'lnum'),
    cell(fmtSize(g.size) || '—', 'lnum'),
  );
  makeDraggable(row, g);
  row.addEventListener('click', () => select(g.id));
  row.addEventListener('dblclick', () => launch(g.id));
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); select(g.id); openCardMenu(g, e); });
  return row;
}
function renderListHead(list) {
  let head = list.querySelector('.lhead');
  if (!head) {
    head = el('div', 'lhead');
    head.setAttribute('role', 'row');
    for (const c of LIST_COLUMNS) {
      const h = el(c.sort ? 'button' : 'div', `lcell lh-${c.key}`, c.label);
      h.setAttribute('role', 'columnheader');
      if (c.sort) {
        h.type = 'button';
        h.dataset.sort = c.sort;
        h.addEventListener('click', () => setSort(c.sort));
      }
      head.append(h);
    }
  }
  head.querySelectorAll('[data-sort]').forEach((h) => {
    const on = h.dataset.sort === state.sort;
    h.classList.toggle('sorted', on);
    h.setAttribute('aria-sort', on ? (state.sort === 'name' ? 'ascending' : 'descending') : 'none');
  });
  return head;
}

function renderItems() {
  const grid = $('#grid'), list = $('#list');
  const asList = state.layout === 'list';
  grid.hidden = asList;
  list.hidden = !asList;
  if (asList) {
    const head = renderListHead(list);
    let body = list.querySelector('.lbody');
    if (!body) { body = el('div', 'lbody'); body.setAttribute('role', 'rowgroup'); }
    if (head.parentNode !== list || body.parentNode !== list) list.replaceChildren(head, body);
    const nodes = lpReconcile(body, state.list, (g) => g.id, itemSig, makeRow);
    for (const n of nodes) n.classList.toggle('selected', n.dataset.id === state.selectedId);
  } else {
    eagerCards = 24; // the first screenful loads eagerly; lazy images in a not-yet-shown window start late
    const nodes = lpReconcile(grid, state.list, (g) => g.id, itemSig, makeCard);
    for (const n of nodes) n.classList.toggle('selected', n.dataset.id === state.selectedId);
  }
  $('#count').textContent = plural(state.list.length, 'game');
  renderEmpty();
}

function renderEmpty() {
  const empty = $('#empty');
  empty.hidden = state.list.length > 0;
  if (empty.hidden) return;
  const clearSearch = () => { $('#search').value = ''; state.query = ''; render(); $('#search').focus(); };
  const coll = filterCollection(state.filter);
  let opts;
  if (state.query) opts = { icon: 'search', title: 'No matches', text: `Nothing in this view matches “${state.query}”.`, action: { label: 'Clear search', onClick: clearSearch } };
  else if (state.source && state.games.some(filterMatcher(state.filter))) opts = { icon: 'filter', title: `No ${SOURCE_LABEL[state.source] || state.source} games here`, text: 'The source filter hides every game here.', action: { label: 'Show all sources', onClick: () => setSource('') } };
  else if (state.filter === 'favorites') opts = { icon: 'star', title: 'No favorites yet', text: 'Star a game to add it here.', action: { label: 'Browse library', onClick: () => navigate('all') } };
  else if (state.filter === 'hidden') opts = { icon: 'eye-off', title: 'No hidden games', text: 'Games you hide appear here.' };
  else if (coll) opts = { icon: 'collection', title: `${coll.name} is empty`, text: 'Drag games onto it in the sidebar.', action: { label: 'Browse library', onClick: () => navigate('all') } };
  else opts = { icon: 'gamepad', title: 'No games found', text: 'Steam, Epic, GOG and Ubisoft games are detected automatically.', action: { label: 'Add game', icon: 'plus', kind: 'primary', onClick: () => openModal(null) } };
  UI.emptyState(empty, opts);
}

let heroToken = 0;
let heroArtKey = null;
async function renderHero() {
  const g = current();
  // same game, same art: keep the hero image/logo (no flicker) and keep the token so a pending load can finish
  const artKey = g ? JSON.stringify([g.id, g.name, g.art, g.source, g.appid]) : null;
  const sameArt = artKey !== null && artKey === heroArtKey;
  heroArtKey = artKey;
  const token = sameArt ? heroToken : ++heroToken;
  const bg = $('#heroBg'), logo = $('#heroLogo'), title = $('#heroTitle');
  for (const b of ['#playBtn', '#detailsBtn', '#favBtn', '#folderBtn', '#moreBtn']) $(b).disabled = !g;
  updatePlayBtn();

  $('#hero').classList.toggle('no-game', !g);
  if (!g) {
    const coll = filterCollection(state.filter);
    title.textContent = !state.games.length ? 'Welcome to Launchpad'
      : coll ? coll.name : state.filter === 'favorites' ? 'Favorites' : state.filter === 'hidden' ? 'Hidden games' : 'Library';
    title.hidden = false;
    logo.hidden = true;
    $('#heroStats').replaceChildren();
    bg.style.backgroundImage = '';
    bg.classList.remove('blurred');
    return;
  }

  title.textContent = g.name;
  if (!sameArt) {
    title.hidden = false;
    logo.hidden = true;
  }
  renderHeroStats(g);

  const fav = state.favorites.has(g.id);
  const favBtn = $('#favBtn');
  favBtn.replaceChildren(icon(fav ? 'star-filled' : 'star', 18));
  favBtn.dataset.tip = fav ? 'Remove from favorites' : 'Add to favorites';
  favBtn.setAttribute('aria-label', favBtn.dataset.tip);
  favBtn.setAttribute('aria-pressed', fav);
  favBtn.classList.toggle('on', fav);
  $('#folderBtn').disabled = g.source === 'custom' && g.missing;

  if (sameArt) return;
  const [heroUrl, logoUrl] = await Promise.all([firstLoading(heroUrls(g)), firstLoading(logoUrls(g))]);
  if (token !== heroToken) return;
  if (heroUrl) {
    bg.style.backgroundImage = `url("${heroUrl}")`;
    bg.classList.remove('blurred');
  } else {
    const cover = await firstLoading(coverUrls(g));
    if (token !== heroToken) return;
    if (cover) bg.style.backgroundImage = `url("${cover}")`;
    else {
      const h = hue(g.name);
      bg.style.backgroundImage = `linear-gradient(120deg, hsl(${h} 45% 20%), hsl(${(h + 50) % 360} 40% 9%))`;
    }
    bg.classList.add('blurred');
  }
  if (logoUrl) {
    logo.src = logoUrl;
    logo.hidden = false;
    title.hidden = true;
  }
}

function stat(label, value, cls) {
  const d = el('div', `stat${cls ? ` ${cls}` : ''}`);
  const dd = el('dd');
  if (value instanceof Node) dd.append(value); else dd.textContent = value;
  d.append(el('dt', null, label), dd);
  return d;
}
function renderHeroStats(g) {
  const stats = [];
  if (state.running.has(g.id)) {
    const since = state.runningSince.get(g.id);
    stats.push(stat('Status', since ? `Playing for ${fmtDuration(Math.max(1, Math.round((Date.now() - since) / 60000)))}` : 'Playing now', 'live'));
  } else stats.push(stat('Last played', g.lastPlayed ? cap(timeAgo(g.lastPlayed)) : 'Never'));
  if (g.playtime) stats.push(stat('Play time', fmtDuration(g.playtime)));
  stats.push(stat('Source', SOURCE_LABEL[g.source] || g.source));
  const size = fmtSize(g.size);
  if (size) stats.push(stat('Size', size));
  if (g.missing) stats.push(stat('Status', 'File missing', 'danger'));
  const mods = window.ModsUI?.heroPill(g);
  if (mods) stats.push(stat('Mods', mods));
  $('#heroStats').replaceChildren(...stats);
}

function select(id, scroll = false) {
  if (id === state.selectedId) return;
  state.selectedId = id;
  document.querySelectorAll('#grid .card.selected, #list .lrow.selected').forEach((c) => c.classList.remove('selected'));
  const node = document.querySelector(`${state.layout === 'list' ? '#list .lrow' : '#grid .card'}[data-id="${CSS.escape(id)}"]`);
  if (node) {
    node.classList.add('selected');
    if (scroll) node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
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
  const fx = window.LaunchFX?.start(g); // full-window launch transition (launch-fx.js)
  if (!fx) toast(`Starting ${g.name}…`);
  let r;
  try { r = await lp.launch(id); } catch (err) { r = { ok: false, error: String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }; }
  if (!r || !r.ok) {
    const error = (r && r.error) || 'Check that it’s still installed.';
    // the launch overlay reports the failure itself; without it, a toast does
    if (fx) fx.done({ ok: false, error });
    else toast(`Couldn’t start ${g.name}. ${error}`, true);
    return;
  }
  fx?.done(r);
  g.lastPlayed = r.lastPlayed;
  if (id === state.selectedId) renderHero();
}

async function toggleFavorite(id = state.selectedId) {
  const g = state.games.find((x) => x.id === id);
  if (!g) return;
  state.favorites = new Set(await lp.toggleList('favorites', g.id));
  render();
}

async function toggleHidden(g) {
  const hiding = !state.hidden.has(g.id);
  state.hidden = new Set(await lp.toggleList('hidden', g.id));
  render();
  toast(hiding ? `${g.name} hidden` : `${g.name} is back in your library`);
}

function openMoreMenu() {
  const g = current();
  if (!g) return;
  const btn = $('#moreBtn');
  btn.setAttribute('aria-expanded', 'true');
  UI.openMenu(gameMenuItems(g, { compact: true }), { anchor: btn, align: 'end' }, { onClose: () => btn.setAttribute('aria-expanded', 'false') });
}

async function removeGame(g) {
  const ok = await confirmDialog({
    title: `Remove ${g.name}?`,
    message: 'It disappears from Launchpad. The game and its files stay on your PC.',
    confirmLabel: 'Remove',
    danger: true,
  });
  if (!ok) return;
  await lp.removeCustom(g.id);
  await load();
}

// ---------- library toolbar ----------
function setSort(sort) {
  if (state.sort === sort) return;
  state.sort = sort;
  $('#sort').value = sort;
  render();
}
function setSource(source) {
  state.source = source;
  $('#sourceFilter').value = source;
  lp.setSetting('sourceFilter', source);
  render();
}
function renderSourceOptions() {
  const sel = $('#sourceFilter');
  const present = [...new Set(state.games.map((g) => g.source))];
  const order = Object.keys(SOURCE_LABEL);
  present.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const opts = [['', 'All sources'], ...present.map((s) => [s, SOURCE_LABEL[s] || s])];
  if (state.source && !present.includes(state.source)) state.source = '';
  const sig = JSON.stringify(opts);
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.replaceChildren(...opts.map(([v, label]) => { const o = el('option', null, label); o.value = v; return o; }));
  }
  sel.value = state.source;
  sel.closest('.dropdown')?.classList.toggle('filtered', !!state.source);
}
function applyLayout(layout) {
  state.layout = layout === 'list' ? 'list' : 'grid';
  document.querySelectorAll('#viewMode [data-mode]').forEach((b) => {
    const on = b.dataset.mode === state.layout;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on);
  });
  $('#gridSize').hidden = state.layout === 'list';
  return state.layout;
}

// ---------- running games ----------
// Shared by the library hero and the details page: a disabled "Playing" state while the game runs.
function setPlayButton(b, running, enabled = true) {
  if (b.dataset.state !== (running ? 'running' : 'play')) {
    b.dataset.state = running ? 'running' : 'play';
    b.replaceChildren(...(running ? [el('span', 'run-dot'), el('span', null, 'Playing')] : [icon('play', 18), el('span', null, 'Play')]));
  }
  b.classList.toggle('running', running);
  b.disabled = running || !enabled;
  if (running) b.dataset.tip = 'Already running'; else delete b.dataset.tip;
}
function updatePlayBtn() {
  const g = current();
  setPlayButton($('#playBtn'), !!g && state.running.has(g.id), !!g);
}

lp.onRunning?.((ids, details) => {
  state.running = new Set(ids);
  const since = new Map((details || []).map((d) => [d.id, d.since]));
  for (const id of ids) if (!since.has(id)) since.set(id, state.runningSince.get(id) || Date.now());
  state.runningSince = since;
  document.querySelectorAll('#grid .card').forEach((card) => {
    const on = state.running.has(card.dataset.id);
    const badge = card.querySelector('.card-running');
    if (on && !badge) card.querySelector('.card-art')?.append(el('span', 'card-running', 'Playing'));
    else if (!on && badge) badge.remove();
  });
  updatePlayBtn();
  if (isLibraryFilter(state.filter)) { const g = current(); if (g) renderHeroStats(g); }
  else views.get(state.filter)?.onRunning?.();
  window.gamePage?.syncRunning();
  window.couch?.syncRunning?.();
  window.NowPlaying?.sync();
});

lp.onGameUpdate?.((u) => {
  const g = state.games.find((x) => x.id === u.id);
  if (!g) return;
  if (u.playtime != null) g.playtime = u.playtime;
  if (u.lastPlayed) g.lastPlayed = u.lastPlayed;
  if (!isLibraryFilter(state.filter) || state.sort === 'recent' || state.sort === 'playtime') render();
  else if (u.id === state.selectedId) renderHero();
});

// ---------- add / edit dialog ----------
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
  $('#modalTitle').textContent = game ? 'Edit game' : 'Add game';
  $('#fName').value = editing.name;
  $('#fPath').value = editing.path;
  $('#fArgs').value = editing.args || '';
  setCover(editing.cover, game?.art.cover);
  $('#modalBack').hidden = false;
  modalFocus = document.activeElement;
  // the dialog owns the keyboard and controller until it closes
  const keys = UI.ownKeys((e) => { if (e.key === 'Escape') { e.preventDefault(); closeModal(); } });
  const pad = UI.padScope('modal', { back: closeModal });
  releaseModal = () => { keys(); pad(); };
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
  let id;
  try {
    id = await lp.saveCustom({
      id: editing.id,
      name: $('#fName').value.trim() || 'Untitled',
      path: editing.path,
      args: $('#fArgs').value.trim(),
      cover: editing.cover,
    });
  } catch (err) {
    return toast(String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true);
  }
  const wasNew = !editing.id;
  closeModal();
  state.selectedId = id;
  if (!isLibraryFilter(state.filter)) state.filter = 'all';
  await load();
  toast(wasNew ? 'Game added' : 'Changes saved');
});

// ---------- wiring ----------
$('#sidebar').addEventListener('click', (e) => {
  const b = e.target.closest('.nav-item[data-filter]');
  if (b) navigate(b.dataset.filter);
});
$('#search').addEventListener('input', (e) => { state.query = e.target.value; render(); });
$('#sort').addEventListener('change', (e) => { state.sort = e.target.value; render(); });
$('#sourceFilter').addEventListener('change', (e) => setSource(e.target.value));
document.querySelectorAll('#viewMode [data-mode]').forEach((b) =>
  b.addEventListener('click', () => {
    if (b.dataset.mode === state.layout) return;
    lp.setSetting('libraryView', applyLayout(b.dataset.mode));
    render();
    document.querySelector(`${state.layout === 'list' ? '#list .lrow' : '#grid .card'}.selected`)?.scrollIntoView({ block: 'nearest' });
  })
);
$('#playBtn').addEventListener('click', () => state.selectedId && launch(state.selectedId));
$('#detailsBtn').addEventListener('click', () => state.selectedId && window.gamePage?.open(state.selectedId));
for (const id of ['#heroTitle', '#heroLogo']) $(id).addEventListener('click', () => state.selectedId && window.gamePage?.open(state.selectedId));
$('#favBtn').addEventListener('click', () => toggleFavorite());
$('#folderBtn').addEventListener('click', () => state.selectedId && lp.openFolder(state.selectedId));
$('#moreBtn').addEventListener('click', openMoreMenu);
$('#addGame').addEventListener('click', () => openModal(null));
// Rescan: refresh the games, then the installed-mod counts that hang off them.
async function rescan() {
  await load();
  await window.ModsUI?.refreshInstalled();
  toast('Library rescanned');
}
$('#refresh').addEventListener('click', rescan);

// ---------- keyboard & controller navigation ----------
function columns() {
  if (state.layout === 'list') return 1;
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
  const step = state.layout === 'list' ? dx + dy : dx + dy * columns();
  const next = Math.min(state.list.length - 1, Math.max(0, i + step));
  select(state.list[next].id, true);
}
// LB/RB walk the sidebar in order (collections included).
function cycleFilter(d) {
  const items = [...document.querySelectorAll('#nav .nav-item[data-filter]')].filter((b) => !b.hidden);
  const keys = items.map((b) => b.dataset.filter);
  const i = Math.max(0, keys.indexOf(state.filter));
  navigate(keys[(i + d + keys.length) % keys.length]);
}

// Library keyboard shortcuts. Overlays (menus, dialogs, the add/edit dialog, the mod drawer, the
// details page, couch mode, the command palette) own the keyboard while open, so this only runs on
// the main views; registered views get their keys through onKey.
const isTyping = (a) => !!a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable);
const onLibrarySurface = (a) => !a || a === document.body || a === $('#main') || !!a.closest?.('#grid, #list, #gridWrap');
const NAV_KEYS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || (window.gamepad && window.gamepad.context !== 'library')) return;
  if (!isLibraryFilter(state.filter)) return views.get(state.filter)?.onKey?.(e);
  const a = document.activeElement;
  const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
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
    if (state.layout === 'list' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
    e.preventDefault();
    if (onControl) a.blur();
    move(...NAV_KEYS[e.key]);
  }
  else if (e.key === 'Enter') { if (!onControl) { e.preventDefault(); state.selectedId && launch(state.selectedId); } }
  else if (e.key === ' ' && !onControl) { e.preventDefault(); state.selectedId && window.gamePage?.open(state.selectedId); }
  else if ((e.ctrlKey && e.key === 'f') || (plain && e.key === '/')) { e.preventDefault(); $('#search').focus(); }
  else if (plain && e.key.length === 1 && e.key !== ' ' && e.key !== '?') $('#search').focus();
});

// Controller input comes from the shared poller in gamepad.js. 'library' is its base context; every
// overlay pushes its own. D-pad/stick move, A plays, X opens details, Y favorites, LB/RB switch views.
(() => {
  const gp = window.gamepad;
  if (!gp) return;
  const inLibrary = (fn) => () => { if (isLibraryFilter(state.filter)) fn(); };
  gp.on('left', inLibrary(() => move(-1, 0)));
  gp.on('right', inLibrary(() => move(1, 0)));
  gp.on('up', inLibrary(() => move(0, -1)));
  gp.on('down', inLibrary(() => move(0, 1)));
  gp.on('confirm', inLibrary(() => state.selectedId && launch(state.selectedId)));
  gp.on('secondary', inLibrary(() => state.selectedId && window.gamePage?.open(state.selectedId)));
  gp.on('favorite', inLibrary(() => toggleFavorite()));
  gp.on('tab-left', () => cycleFilter(-1));
  gp.on('tab-right', () => cycleFilter(1));
})();
