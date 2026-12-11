const $ = (s) => document.querySelector(s);
const lp = window.api;

const CDN = (appid) => `lpimg://steam/${appid}/`; // [perf] Steam CDN via the lpimg:// disk cache (lib/image-cache.js)
const SOURCE_LABEL = { steam: 'Steam', epic: 'Epic', custom: 'PC' };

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
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`;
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
  t.textContent = msg;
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
  if (!state.games.length) {
    $('#empty').hidden = false;
    $('#empty').textContent = 'Scanning your library…';
  }
  applyLibrary(await lp.getLibrary(), keepSelection);
}
function applyLibrary(lib, keepSelection = true) {
  if (!lib || !Array.isArray(lib.games)) return;
  if (lib.scanId && lib.scanId === state.scanId) return; // already applied
  state.scanId = lib.scanId || null;
  state.games = lib.games;
  state.favorites = new Set(lib.favorites);
  state.hidden = new Set(lib.hidden);
  $('#minimizeOnLaunch').checked = !!lib.settings.minimizeOnLaunch;
  if (!keepSelection) state.selectedId = null;
  if (!lib.cached && !lib.steamFound && !state.steamWarned) {
    state.steamWarned = true;
    toast('Steam wasn’t found. You can still add games manually.');
  }
  lpPruneCache($('#grid'), new Set(state.games.map((g) => g.id)));
  render();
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
  else list.sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0) || byName(a, b));
  return list;
}

const current = () => state.games.find((g) => g.id === state.selectedId);

// ---------- rendering ----------
function render() {
  for (const f of ['all', 'favorites']) {
    const n = state.games.filter((g) => matches(g, f)).length;
    document.querySelector(`[data-count="${f}"]`).textContent = n || '';
  }
  document.querySelector('[data-count="mods"]').textContent = state.mods?.length || '';
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.filter === state.filter));

  const modsMode = state.filter === 'mods';
  $('#hero').hidden = $('#toolbar').hidden = $('#gridWrap').hidden = modsMode;
  $('#modsView').hidden = !modsMode;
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
  if (state.favorites.has(g.id)) art.append(el('span', 'card-fav', '★'));
  const play = el('span', 'card-play', '▶');
  play.title = 'Play';
  play.addEventListener('click', (e) => { e.stopPropagation(); select(g.id); launch(g.id); });
  art.append(play);

  card.append(art, el('div', 'card-name', g.name));
  card.addEventListener('click', () => select(g.id));
  card.addEventListener('dblclick', () => launch(g.id));
  return card;
}

// [perf] a card is rebuilt only when something it shows changes. If makeCard() starts reading other
// state (e.g. a "running" set), add it here.
let eagerCards = 0;
function cardSig(g) {
  return JSON.stringify(g) + (state.favorites.has(g.id) ? '|fav' : '');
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
    empty.textContent = state.query
      ? `No games match “${state.query}”.`
      : state.filter === 'favorites' ? 'No favorites yet. Select a game and press ☆.'
      : 'No games found yet. Add any .exe or shortcut with “+ Add a game”.';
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
  for (const b of ['#playBtn', '#favBtn', '#folderBtn', '#moreBtn']) $(b).disabled = disabled;
  $('#moreMenu').hidden = true;

  if (!g) {
    title.textContent = state.games.length ? '' : 'Welcome to Launchpad';
    logo.hidden = true;
    meta.replaceChildren();
    bg.style.backgroundImage = 'radial-gradient(circle at 30% 20%, #26305a, #0b0d12 70%)';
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
  const size = fmtSize(g.size);
  if (size) pills.push(el('span', null, `· ${size}`));
  if (g.missing) pills.push(el('span', 'pill warn', 'File missing'));
  const modsFor = (state.mods || []).filter((m) => m.gameId === g.id);
  if (modsFor.length) {
    const installed = modsFor.filter((m) => m.installedVersion).length;
    const b = el('button', 'pill mods', `🧩 ${modsFor.length} mod${modsFor.length > 1 ? 's' : ''}${installed ? ` · ${installed} installed` : ''}`);
    b.addEventListener('click', () => showModsFor(g.id));
    pills.push(b);
  }
  meta.replaceChildren(...pills);

  const fav = state.favorites.has(g.id);
  $('#favBtn').textContent = fav ? '★' : '☆';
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
  launching = true;
  setTimeout(() => (launching = false), 1500);
  toast(`Launching ${g.name}…`);
  const r = await lp.launch(id);
  if (!r.ok) return toast(`Couldn’t launch: ${r.error}`, true);
  g.lastPlayed = r.lastPlayed;
  if (id === state.selectedId) renderHero();
}

async function toggleFavorite() {
  const g = current();
  if (!g) return;
  state.favorites = new Set(await lp.toggleList('favorites', g.id));
  render();
}

function buildMenu() {
  const g = current();
  const menu = $('#moreMenu');
  const items = [];
  if (g.source === 'steam') {
    items.push(['Open in Steam', () => lp.openSteam(g.id, 'library')]);
    items.push(['Store page', () => lp.openSteam(g.id, 'store')]);
  }
  if (g.source === 'custom') items.push(['Edit…', () => openModal(g)]);
  items.push(['Mods for this game', () => showModsFor(g.id)]);
  if (g.source === 'custom') {
    items.push(['Remove from Launchpad', async () => {
      if (!confirm(`Remove “${g.name}” from Launchpad? (The game itself is not deleted.)`)) return;
      await lp.removeCustom(g.id);
      await load();
    }, 'danger']);
  }
  menu.replaceChildren(...items.map(([label, fn, cls]) => {
    const b = el('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', () => { menu.hidden = true; fn(); });
    return b;
  }));
}

// ---------- mods ----------
async function loadMods(showToast = false) {
  state.modsLoading = true;
  state.modsError = '';
  if (state.filter === 'mods') renderMods();
  const r = await lp.getMods();
  state.modsLoading = false;
  state.modsRepo = r.repo || state.modsRepo;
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
  a.style.color = 'var(--accent)';
  a.addEventListener('click', (e) => { e.preventDefault(); lp.openUrl(repoUrl); });
  sub.append(a);

  renderModGameOptions();
  $('#modsRefresh').disabled = state.modsLoading;

  const q = state.modQuery.trim().toLowerCase();
  const list = (state.mods || [])
    .filter((m) => !state.modGame || (m.gameId || `name:${m.gameName}`) === state.modGame)
    .filter((m) => modMatchesQuery(m, q))
    .sort((x, y) => (!!y.gameId - !!x.gameId) || x.gameName.localeCompare(y.gameName) || x.name.localeCompare(y.name));

  $('#modsGrid').replaceChildren(...list.map(makeModCard));
  const empty = $('#modsEmpty');
  empty.hidden = list.length > 0;
  if (state.modsLoading && !state.mods) empty.textContent = 'Loading mods from GitHub…';
  else if (state.modsError) empty.textContent = `Couldn’t load mods: ${state.modsError}`;
  else if (!state.mods?.length) empty.textContent = 'No mods in the repo yet. Add a folder with a mod.json to it and hit Refresh.';
  else if (state.modGame && !q) empty.textContent = 'No mods for this game yet.';
  else empty.textContent = 'No mods match your search.';
}

function makeModCard(m) {
  const card = el('div', 'mod-card');
  const game = state.games.find((g) => g.id === m.gameId);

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
  if (m.installedVersion) thumb.append(el('span', 'mod-installed-badge', 'Installed'));

  const body = el('div', 'mod-body');

  // what the mod is for
  const forRow = el('div', 'mod-for');
  const forBtn = el('button');
  forBtn.type = 'button';
  if (game) {
    const cov = coverUrls(game)[0];
    if (cov) { const ci = el('img'); ci.src = cov; ci.onerror = () => ci.remove(); forBtn.append(ci); }
    forBtn.title = `Go to ${game.name}`;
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
      ? el('span', 'ok', 'BepInEx ✓ ready')
      : el('span', 'req', game ? 'Needs BepInEx: sets up automatically' : 'Needs BepInEx'));
  }
  if (m.requires && !/^\s*bepinex[\s\d.x]*$/i.test(m.requires)) meta.append(el('span', 'req', `Requires: ${m.requires}`));
  if (m.files?.length) meta.append(el('span', null, `${m.files.length} file${m.files.length > 1 ? 's' : ''}${m.installPath ? ` → ${m.installPath}/` : ''}`));
  if (meta.childElementCount) body.append(meta);
  if (m.error) body.append(el('div', 'mod-err', m.error));

  // actions
  const actions = el('div', 'mod-actions');
  const busy = state.busyMods.has(m.id);
  const btn = (label, cls, fn, disabled) => {
    const b = el('button', `btn ${cls}`, label);
    b.disabled = !!disabled || busy;
    b.addEventListener('click', fn);
    actions.append(b);
  };
  if (!m.broken) {
    const outdated = m.installedVersion && m.version && m.installedVersion !== m.version;
    if (!m.installedVersion) btn(busy ? (m.needsBepInEx && !m.bepinexReady ? 'Setting up BepInEx…' : 'Installing…') : 'Install', 'install', () => modAction(m, 'install'), !game || m.error);
    else if (outdated) btn(busy ? 'Updating…' : `Update to v${m.version}`, 'install', () => modAction(m, 'install'), !game || m.error);
    if (m.installedVersion) btn(busy && !outdated ? 'Removing…' : 'Uninstall', 'ghost danger', () => modAction(m, 'uninstall'));
    if (m.link) btn('Website', 'ghost', () => lp.openUrl(m.link));
  }
  if (m.pageUrl) btn('View files', 'ghost', () => lp.openUrl(m.pageUrl));
  body.append(actions);

  card.append(thumb, body);
  return card;
}

async function modAction(m, kind) {
  if (kind === 'uninstall' && !confirm(`Uninstall “${m.name}” from ${m.gameName}?`)) return;
  state.busyMods.add(m.id);
  renderMods();
  const r = kind === 'install' ? await lp.installMod(m.id) : await lp.uninstallMod(m.id);
  state.busyMods.delete(m.id);
  if (r.ok) {
    state.mods = r.mods;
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
  $('#fName').focus();
  $('#fName').select();
}
const closeModal = () => { $('#modalBack').hidden = true; editing = null; };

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
  closeModal();
  state.selectedId = id;
  await load();
  toast('Saved');
});

// ---------- wiring ----------
document.querySelectorAll('.nav-item').forEach((b) =>
  b.addEventListener('click', () => { state.filter = b.dataset.filter; render(); })
);
$('#search').addEventListener('input', (e) => { state.query = e.target.value; render(); });
$('#sort').addEventListener('change', (e) => { state.sort = e.target.value; render(); });
$('#playBtn').addEventListener('click', () => state.selectedId && launch(state.selectedId));
$('#favBtn').addEventListener('click', toggleFavorite);
$('#folderBtn').addEventListener('click', () => state.selectedId && lp.openFolder(state.selectedId));
$('#moreBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  const m = $('#moreMenu');
  if (m.hidden) buildMenu();
  m.hidden = !m.hidden;
});
document.addEventListener('click', () => ($('#moreMenu').hidden = true));
$('#addGame').addEventListener('click', () => openModal(null));
$('#refresh').addEventListener('click', async () => { await load(); toast('Library rescanned'); });
$('#minimizeOnLaunch').addEventListener('change', (e) => lp.setSetting('minimizeOnLaunch', e.target.checked));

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
const FILTERS = ['all', 'favorites', 'mods'];
function cycleFilter(d) {
  const i = Math.max(0, FILTERS.indexOf(state.filter));
  state.filter = FILTERS[(i + d + FILTERS.length) % FILTERS.length];
  render();
}

document.addEventListener('keydown', (e) => {
  if (!$('#modalBack').hidden) { if (e.key === 'Escape') closeModal(); return; }
  if (state.filter === 'mods') {
    const typing = document.activeElement === $('#modSearch');
    if (typing && e.key === 'Escape') { $('#modSearch').value = ''; state.modQuery = ''; renderMods(); $('#modSearch').blur(); }
    else if (!typing && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && e.key !== ' ') $('#modSearch').focus();
    return;
  }
  const inSearch = document.activeElement === $('#search');
  const keys = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (inSearch) {
    if (e.key === 'Escape') { $('#search').value = ''; state.query = ''; render(); $('#search').blur(); }
    else if (e.key === 'ArrowDown' || e.key === 'Enter') { $('#search').blur(); if (e.key === 'Enter' && state.list.length === 1) launch(state.list[0].id); }
    return;
  }
  if (keys[e.key]) { e.preventDefault(); move(...keys[e.key]); }
  else if (e.key === 'Enter') { e.preventDefault(); state.selectedId && launch(state.selectedId); }
  else if ((e.ctrlKey && e.key === 'f') || e.key === '/') { e.preventDefault(); $('#search').focus(); }
  else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && e.key !== ' ') { $('#search').focus(); }
});

// Xbox-style layout: 0=A 3=Y 4=LB 5=RB 12-15=D-pad
const pad = { held: {}, nextRepeat: {} };
function pollGamepad(t) {
  const gp = [...navigator.getGamepads()].find(Boolean);
  if (gp && $('#modalBack').hidden && document.hasFocus()) {
    const modsMode = state.filter === 'mods';
    const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
    const input = {
      left: gp.buttons[14]?.pressed || ax < -0.5,
      right: gp.buttons[15]?.pressed || ax > 0.5,
      up: gp.buttons[12]?.pressed || ay < -0.5,
      down: gp.buttons[13]?.pressed || ay > 0.5,
      a: gp.buttons[0]?.pressed,
      y: gp.buttons[3]?.pressed,
      lb: gp.buttons[4]?.pressed,
      rb: gp.buttons[5]?.pressed,
    };
    const actions = {
      left: () => move(-1, 0), right: () => move(1, 0), up: () => move(0, -1), down: () => move(0, 1),
      a: () => state.selectedId && launch(state.selectedId), y: toggleFavorite,
      lb: () => cycleFilter(-1), rb: () => cycleFilter(1),
    };
    const repeats = new Set(['left', 'right', 'up', 'down']);
    for (const [k, down] of Object.entries(input)) {
      const allowed = !modsMode || k === 'lb' || k === 'rb';
      if (down && !pad.held[k] && allowed) { actions[k](); pad.nextRepeat[k] = t + 380; }
      else if (down && allowed && repeats.has(k) && t >= pad.nextRepeat[k]) { actions[k](); pad.nextRepeat[k] = t + 110; }
      pad.held[k] = down;
    }
  }
  requestAnimationFrame(pollGamepad);
}
requestAnimationFrame(pollGamepad);

load().then(() => loadMods());
