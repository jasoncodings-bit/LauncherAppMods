// Mods view, Browse tab: loading the mod list, filtering and the mod cards.
// The Installed tab, the details drawer and update-all live in mods-manager.js (ModsUI).

// Startup, Home and the Mods view can all ask for the list at once: callers share one request.
// force (the reload buttons) still waits for that request, then fetches again.
let modsInFlight = null;
function loadMods(force = false) {
  if (modsInFlight && !force) return modsInFlight;
  const p = (modsInFlight || Promise.resolve()).catch(() => {})
    .then(() => fetchMods(force))
    .finally(() => { if (modsInFlight === p) modsInFlight = null; });
  modsInFlight = p;
  return p;
}
async function fetchMods(showToast) {
  state.modsLoading = true;
  state.modsError = '';
  if (state.filter === 'mods') renderMods();
  let r;
  try { r = await lp.getMods(); } catch (err) { r = { ok: false, error: String(err?.message || err) }; }
  state.modsLoading = false;
  state.modsRepo = r.repo || state.modsRepo;
  ModsUI.onModsLoaded(r);
  if (r.ok) {
    state.mods = r.mods;
    if (showToast) toast(`Found ${plural(r.mods.length, 'mod')}`);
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
  navigate('mods');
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

const modRepoName = () => state.modsRepo || 'jasoncodings-bit/LauncherAppMods';

function renderMods() {
  const repoUrl = `https://github.com/${modRepoName()}`;
  const sub = $('#modsSub');
  sub.replaceChildren(document.createTextNode('From '));
  const a = el('a', 'link', modRepoName());
  a.href = '#';
  a.addEventListener('click', (e) => { e.preventDefault(); lp.openUrl(repoUrl); });
  sub.append(a);

  renderModGameOptions();
  $('#modsRefresh').disabled = state.modsLoading;
  const chips = modChipsHost();
  const installedTab = ModsUI.renderTab();
  $('#modGame').classList.toggle('mb-hidden-select', !installedTab);
  if (installedTab) { chips.hidden = true; return; }

  const q = state.modQuery.trim().toLowerCase();
  const gameKey = (m) => m.gameId || `name:${m.gameName}`;
  const searched = (state.mods || []).filter((m) => modMatchesQuery(m, q));
  if (state.modsLoading && !state.mods) {
    chips.hidden = false;
    chips.replaceChildren(...[0, 1, 2].map(() => el('span', 'mb-chip skeleton shimmer')));
  } else renderModChips(chips, searched, gameKey);
  const list = searched
    .filter((m) => !state.modGame || gameKey(m) === state.modGame)
    .sort((x, y) => (!!y.gameId - !!x.gameId) || x.gameName.localeCompare(y.gameName) || x.name.localeCompare(y.name));

  const grid = $('#modsGrid');
  const skeleton = state.modsLoading && !state.mods;
  grid.className = 'mb-store';
  if (skeleton) grid.replaceChildren(modSkeletonFeatured(), modSkeletonGroup());
  else grid.replaceChildren(...modStoreSections(list, gameKey, q));
  const empty = $('#modsEmpty');
  empty.hidden = list.length > 0 || skeleton;
  if (empty.hidden) return;
  const refresh = { label: 'Try again', icon: 'refresh', onClick: () => loadMods(true) };
  if (state.modsError) UI.emptyState(empty, { icon: 'alert', tone: 'error', title: 'Couldn’t load mods', text: state.modsError, action: refresh });
  else if (!state.mods?.length) UI.emptyState(empty, { icon: 'puzzle', title: 'No mods yet', text: 'Add a folder with a mod.json to the repository, then reload.', action: { ...refresh, label: 'Reload' } });
  else if (state.modGame && !q) UI.emptyState(empty, { icon: 'puzzle', title: 'No mods for this game', text: 'Mods for your other games are under All.', action: { label: 'Show all mods', onClick: () => { state.modGame = ''; renderMods(); } } });
  else UI.emptyState(empty, { icon: 'search', title: 'No matches', text: 'No mods match your search.', action: { label: 'Clear search', onClick: () => { $('#modSearch').value = ''; state.modQuery = ''; renderMods(); } } });
}

function modChipsHost() {
  let host = $('#modChips');
  if (!host) {
    host = el('div', 'mb-chips');
    host.id = 'modChips';
    host.setAttribute('role', 'tablist');
    host.setAttribute('aria-label', 'Filter by game');
    $('#modsWrap').prepend(host);
  }
  return host;
}

function modGameThumb(game, name, cls) {
  const box = el('span', cls);
  const fb = () => box.replaceChildren(el('span', 'mb-thumb-letter', (name || '?').trim().charAt(0).toUpperCase()));
  const urls = game ? coverUrls(game) : [];
  if (urls.length) box.append(artImg(urls, fb)); else fb();
  return box;
}

// Chips double as the game filter; #modGame stays in sync for anything else that reads it.
function renderModChips(host, mods, gameKey) {
  const counts = new Map();
  for (const m of mods) if (!m.broken) {
    const k = gameKey(m);
    if (!counts.has(k)) counts.set(k, { name: m.gameName, gameId: m.gameId, n: 0 });
    counts.get(k).n++;
  }
  if (state.modGame && !counts.has(state.modGame)) {
    const g = state.games.find((x) => x.id === state.modGame);
    counts.set(state.modGame, { name: g ? g.name : state.modGame, gameId: g && g.id, n: 0 });
  }
  const entries = [...counts].sort((a, b) => a[1].name.localeCompare(b[1].name));
  host.hidden = !entries.length;
  const chip = (key, label, n, thumb) => {
    const b = el('button', 'mb-chip');
    b.type = 'button';
    b.setAttribute('role', 'tab');
    const active = (state.modGame || '') === key;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', active);
    if (!thumb) { thumb = el('span', 'mb-chip-thumb all'); thumb.append(icon('grid', 14)); }
    b.append(thumb);
    b.append(el('span', 'mb-chip-name', label), el('span', 'mb-chip-n', String(n)));
    b.addEventListener('click', () => { state.modGame = key; $('#modGame').value = key; renderMods(); });
    return b;
  };
  host.replaceChildren(
    chip('', 'All', mods.filter((m) => !m.broken).length, null),
    ...entries.map(([k, v]) => chip(k, v.name, v.n, modGameThumb(state.games.find((g) => g.id === v.gameId), v.name, 'mb-chip-thumb'))),
  );
}

function modOutdated(m) {
  return !m.broken && m.installedVersion && m.version && m.installedVersion !== m.version;
}

function modStoreSections(list, gameKey, q) {
  if (!list.length) return [];
  const out = [];
  let rest = list;
  // Feature one mod (an update first) when browsing without a search.
  if (!q && list.length > 1) {
    const feat = list.find((m) => modOutdated(m)) || list.find((m) => !m.broken && !m.installedVersion) || list[0];
    out.push(makeModFeatured(feat));
    rest = list.filter((m) => m !== feat);
  }
  const groups = new Map();
  for (const m of rest) {
    const k = gameKey(m);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(m);
  }
  for (const mods of groups.values()) {
    const first = mods[0];
    const game = state.games.find((g) => g.id === first.gameId);
    const sec = el('section', 'mb-group');
    const head = el('header', 'mb-group-head');
    head.append(modGameThumb(game, first.gameName, 'mb-group-thumb'));
    const t = el('div', 'mb-group-title');
    t.append(el('h2', null, first.gameName));
    const total = list.filter((m) => gameKey(m) === gameKey(first)).length;
    const inst = mods.filter((m) => m.installedVersion).length;
    t.append(el('p', null, [plural(total, 'mod'), inst ? `${inst} installed` : '', game ? '' : 'Game not installed'].filter(Boolean).join(' · ')));
    head.append(t);
    if (game) {
      const go = el('button', 'btn ghost small', null);
      go.type = 'button';
      go.append(el('span', null, 'Open game'), icon('chevron-right', 14));
      go.addEventListener('click', () => goToGame(game));
      head.append(go);
    }
    const grid = el('div', 'mb-grid');
    grid.append(...mods.map(makeModCard));
    sec.append(head, grid);
    out.push(sec);
  }
  return out;
}

function makeModFeatured(m) {
  const card = makeModCard(m);
  card.classList.add('mb-featured');
  card.querySelector('.mod-installed-badge.update')?.remove();
  const body = card.querySelector('.mod-body');
  body.prepend(el('div', 'mb-feat-label', modOutdated(m) ? 'Update available' : 'Featured mod'));
  return card;
}

function modSkeletonFeatured() {
  const c = modSkeletonCards(1)[0];
  c.classList.add('mb-featured');
  return c;
}

function modSkeletonGroup() {
  const sec = el('section', 'mb-group');
  const head = el('header', 'mb-group-head');
  head.innerHTML = '<span class="mb-group-thumb shimmer"></span><div class="mb-group-title"><div class="sk-line lg shimmer w-40"></div></div>';
  const grid = el('div', 'mb-grid');
  grid.append(...modSkeletonCards(3));
  sec.append(head, grid);
  return sec;
}

function goToGame(game) {
  state.query = '';
  $('#search').value = '';
  state.selectedId = game.id;
  navigate('all');
  select(game.id, true);
}

function modMenuItems(m, game) {
  const items = [{ label: 'Details', icon: 'info', onSelect: () => ModsUI.openDetails(m.id) }];
  if (game) items.push({ label: `Go to ${game.name}`, icon: 'gamepad', onSelect: () => goToGame(game) });
  if (m.link || m.pageUrl) items.push('sep');
  if (m.link) items.push({ label: 'Website', icon: 'external-link', onSelect: () => lp.openUrl(m.link) });
  if (m.pageUrl) items.push({ label: 'View on GitHub', icon: 'external-link', onSelect: () => lp.openUrl(m.pageUrl) });
  if (m.installedVersion && !m.broken) {
    items.push('sep', { label: 'Uninstall', icon: 'trash', danger: true, disabled: state.busyMods.has(m.id), onSelect: () => modAction(m, 'uninstall') });
  }
  return items;
}

function makeModCard(m) {
  const card = el('div', 'mod-card mb-card');
  const game = state.games.find((g) => g.id === m.gameId);
  card.addEventListener('click', (e) => { if (!e.target.closest('button, a')) ModsUI.openDetails(m.id); });
  card.addEventListener('contextmenu', (e) => { e.preventDefault(); UI.openMenu(modMenuItems(m, game), { x: e.clientX, y: e.clientY }); });

  // the mod's own image, else the game's art
  const thumb = el('div', 'mod-thumb');
  const urls = [lpImg(m.imageUrl), ...(game ? [...heroUrls(game), ...coverUrls(game)] : [])].filter(Boolean);
  const fallback = () => thumb.prepend(makeFallback({ name: m.name, icon: game?.icon }));
  if (urls.length) thumb.append(artImg(urls, fallback)); else fallback();
  if (m.category) thumb.append(el('span', 'mod-cat', m.category));
  const outdated = !m.broken && m.installedVersion && m.version && m.installedVersion !== m.version;
  if (m.installedVersion) {
    thumb.append(el('span', `mod-installed-badge${m.disabled ? ' off' : outdated ? ' update' : ''}`, m.disabled ? 'Disabled' : outdated ? 'Update' : 'Installed'));
  }

  const body = el('div', 'mod-body');

  const forRow = el('div', 'mb-for');
  const forBtn = el('button');
  forBtn.type = 'button';
  forBtn.append(document.createTextNode('for '), el('b', null, m.gameName));
  if (game) {
    forBtn.dataset.tip = `Go to ${game.name}`;
    forBtn.addEventListener('click', () => goToGame(game));
  } else {
    forBtn.disabled = true;
  }
  forRow.append(forBtn);
  if (!m.broken && !game) forRow.append(el('span', 'mb-missing', 'not installed'));

  const h = el('h3', null, m.name);
  if (m.version) h.append(el('small', null, `v${m.version}`));
  body.append(forRow, h);
  if (m.description) body.append(el('p', 'mod-desc', m.description));

  const metaEl = el('div', 'mb-meta');
  const addMeta = (text, cls) => {
    if (metaEl.childElementCount) metaEl.append(el('span', 'mb-dot', '·'));
    metaEl.append(el('span', cls || null, text));
  };
  if (m.author) addMeta(m.author);
  if (m.tags && m.tags.length) addMeta(m.tags.slice(0, 3).join(', '));
  if (m.needsBepInEx) addMeta(m.bepinexReady ? 'BepInEx ready' : 'Needs BepInEx', m.bepinexReady ? null : 'warn');
  if (m.requires && !/^\s*bepinex[\s\d.x]*$/i.test(m.requires)) addMeta(`Requires ${m.requires}`, 'warn');
  if (metaEl.childElementCount) body.append(metaEl);
  if (m.error) body.append(el('div', 'mod-err', m.error));

  // one primary action, everything else in the overflow menu
  const actions = el('div', 'mod-actions mb-actions');
  const busy = state.busyMods.has(m.id);
  const action = (label, cls, fn, opts = {}) => {
    const b = el('button', `btn small ${cls}`);
    b.type = 'button';
    if (opts.spin) b.append(el('span', 'spinner'));
    else if (opts.ico) b.append(icon(opts.ico, 15));
    b.append(el('span', null, label));
    b.disabled = !!opts.disabled;
    if (opts.tip) b.dataset.tip = opts.tip;
    b.addEventListener('click', fn);
    actions.append(b);
    return b;
  };
  if (!m.broken) {
    const blocked = !game || !!m.error;
    const tip = !game ? `Install ${m.gameName} first` : '';
    if (!m.installedVersion) {
      action(busy ? (m.needsBepInEx && !m.bepinexReady ? 'Setting up BepInEx…' : 'Installing…') : 'Install', 'primary',
        () => modAction(m, 'install'), { disabled: blocked || busy, spin: busy, ico: 'download', tip });
    } else if (outdated) {
      action(busy ? 'Updating…' : `Update to v${m.version}`, 'primary', () => modAction(m, 'install'),
        { disabled: blocked || busy, spin: busy, ico: 'download', tip });
    } else {
      action(busy ? 'Removing…' : m.disabled ? 'Installed, disabled' : 'Installed', 'mb-state',
        () => ModsUI.openDetails(m.id), { spin: busy, ico: busy ? null : 'check', tip: 'Manage' });
    }
  }
  const more = el('button', 'btn icon subtle small mb-more');
  more.type = 'button';
  more.dataset.tip = 'More';
  more.setAttribute('aria-label', 'More actions');
  more.append(icon('more', 16));
  more.addEventListener('click', () => UI.openMenu(modMenuItems(m, game), { anchor: more }));
  actions.append(more);
  body.append(actions);

  card.append(thumb, body);
  return card;
}

// Install, update or uninstall. Callable from any view (Mods, Home, the drawer), so it re-renders
// whichever view is active, and a mod already being worked on is left alone.
async function modAction(m, kind) {
  if (state.busyMods.has(m.id)) return;
  if (kind === 'uninstall' && !(await confirmDialog({
    title: `Uninstall ${m.name}?`,
    message: `Its files are removed from ${m.gameName}. You can reinstall it any time.`,
    confirmLabel: 'Uninstall',
    danger: true,
  }))) return;
  if (state.busyMods.has(m.id)) return;
  state.busyMods.add(m.id);
  render();
  let r;
  try { r = kind === 'install' ? await lp.installMod(m.id) : await lp.uninstallMod(m.id); }
  catch (err) { r = { ok: false, error: String(err?.message || err) }; }
  state.busyMods.delete(m.id);
  if (r.ok) {
    state.mods = r.mods;
    ModsUI.refreshInstalled();
    toast(kind === 'uninstall' ? `${m.name} uninstalled`
      : r.bepinex ? `BepInEx set up and ${m.name} installed`
      : `${m.name} installed for ${m.gameName}`);
  } else {
    toast(r.error || 'Something went wrong.', true);
  }
  render();
}

$('#modSearch').addEventListener('input', (e) => { state.modQuery = e.target.value; renderMods(); });
$('#modGame').addEventListener('change', (e) => { state.modGame = e.target.value; renderMods(); });

$('#modsRefresh').addEventListener('click', () => loadMods(true));

registerView('mods', {
  el: $('#modsView'),
  render() {
    if (!state.mods && !state.modsLoading) loadMods();
    renderMods();
  },
  onKey(e) {
    const a = document.activeElement;
    if (a === $('#modSearch') && e.key === 'Escape') { $('#modSearch').value = ''; state.modQuery = ''; renderMods(); $('#modSearch').blur(); }
    else if (!isTyping(a) && !e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1 && e.key !== ' ' && e.key !== '?') $('#modSearch').focus();
  },
});
