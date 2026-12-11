// Extend → Games: the user's own games from the repo (folders with a game.json; see lib/repo-games.js).
// Install downloads the game into %LOCALAPPDATA%\Launchpad\Games; installed games also join the library.
// Uses renderer.js globals: $, el, lp, state, render, toast, launch, select, timeAgo, fmtSize, makeFallback, lpImg.
const RepoGamesUI = (() => {
  const ui = { games: null, loading: false, error: '', offline: null, query: '', busy: new Map(), progress: new Map(), open: new Set() };

  async function load(force = false) {
    ui.loading = true;
    ui.error = '';
    if (state.filter === 'games') renderView();
    const r = await lp.getRepoGames(force);
    ui.loading = false;
    ui.games = r.games || [];
    ui.error = r.ok ? '' : r.error;
    ui.offline = r.offline ? { at: r.cachedAt, error: r.error } : null;
    updateCount();
    if (state.filter === 'games') renderView();
    if (force && r.ok && !r.offline) toast(`Found ${ui.games.length} game${ui.games.length === 1 ? '' : 's'}`);
  }

  function updateCount() {
    const n = (ui.games || []).filter((g) => !g.broken).length;
    const c = document.querySelector('[data-count="games"]');
    if (c) c.textContent = n || '';
  }

  const repoName = () => state.modsRepo || 'jasoncodings-bit/LauncherAppMods';

  function renderView() {
    const sub = $('#gamesSub');
    sub.replaceChildren(document.createTextNode('From '));
    const a = el('a', 'link', repoName());
    a.href = '#';
    a.addEventListener('click', (e) => { e.preventDefault(); lp.openUrl(`https://github.com/${repoName()}`); });
    sub.append(a);
    if (ui.offline) sub.append(el('span', 'faint', `· Offline, showing the list from ${timeAgo(ui.offline.at) || 'earlier'}`));
    $('#gamesRefresh').disabled = ui.loading;

    const q = ui.query.trim().toLowerCase();
    const list = (ui.games || [])
      .filter((g) => !q || [g.name, g.description, g.genre, g.author, ...(g.tags || [])].join(' ').toLowerCase().includes(q))
      .sort((x, y) => (!!y.installed - !!x.installed) || x.name.localeCompare(y.name));

    $('#gamesGrid').replaceChildren(...list.map(card));
    const empty = $('#gamesEmpty');
    empty.hidden = list.length > 0;
    if (list.length) return;
    if (ui.loading && !ui.games) UI.emptyState(empty, { icon: 'refresh', title: 'Loading games', text: 'Reading the game list from GitHub.' });
    else if (ui.error) UI.emptyState(empty, { icon: 'alert', tone: 'danger', title: 'Couldn’t load games', text: ui.error, action: { label: 'Try again', icon: 'refresh', onClick: () => load(true) } });
    else if (q) UI.emptyState(empty, { icon: 'search', title: 'No matches', text: `No games match “${ui.query}”.` });
    else UI.emptyState(empty, { icon: 'gamepad', title: 'No games yet', text: 'Add a folder with a game.json to the repo, then refresh. See the repo README for the format.', action: { label: 'Open the repo', icon: 'external', onClick: () => lp.openUrl(`https://github.com/${repoName()}`) } });
  }

  function card(g) {
    const c = el('div', 'mod-card rg-card');
    if (ui.open.has(g.id)) c.classList.add('open');
    const lib = state.games.find((x) => x.id === g.libraryId);

    const thumb = el('div', 'mod-thumb');
    const src = g.imageUrl ? lpImg(g.imageUrl) : lib?.art?.cover;
    const fallback = () => thumb.prepend(makeFallback({ name: g.name }));
    if (src) {
      const img = el('img');
      img.loading = 'lazy';
      img.alt = '';
      img.onerror = () => { img.remove(); fallback(); };
      img.src = src;
      thumb.append(img);
    } else fallback();
    if (g.genre) thumb.append(el('span', 'mod-cat', g.genre));
    const outdated = g.installed && g.version && g.installedVersion !== g.version;
    if (g.installed) thumb.append(el('span', `mod-installed-badge${outdated ? ' update' : ''}`, outdated ? 'Update available' : 'Installed'));

    const body = el('div', 'mod-body');
    const h = el('h3', null, g.name);
    if (g.version) h.append(el('small', null, `v${g.version}`));
    body.append(h);
    if (g.description) {
      body.append(el('p', 'mod-desc', g.description));
      if (g.description.length > 220) {
        const more = el('button', 'rg-more', ui.open.has(g.id) ? 'Show less' : 'Read more');
        more.type = 'button';
        more.addEventListener('click', () => { ui.open.has(g.id) ? ui.open.delete(g.id) : ui.open.add(g.id); renderView(); });
        body.append(more);
      }
    }
    const meta = el('div', 'mod-meta');
    if (g.author) meta.append(el('span', null, `by ${g.author}`));
    for (const t of g.tags || []) meta.append(el('span', null, t));
    if (lib && lib.size) meta.append(el('span', null, fmtSize(lib.size)));
    if (lib && lib.lastPlayed) meta.append(el('span', null, `Played ${timeAgo(lib.lastPlayed)}`));
    if (meta.childElementCount) body.append(meta);
    if (g.error) body.append(el('div', 'rg-err', g.error));

    const prog = ui.progress.get(g.id);
    if (ui.busy.has(g.id) && prog !== undefined) body.append(progressBar(ui.busy.get(g.id), prog));
    else body.append(actions(g, lib, outdated));
    c.append(thumb, body);
    return c;
  }

  function progressBar(kind, p) {
    const wrap = el('div', 'rg-progress');
    const label = el('div', 'rg-progress-label');
    let pct = null;
    let right = '';
    if (p && p.total) {
      pct = Math.min(100, Math.round((p.received / p.total) * 100));
      right = p.files ? `${p.received} of ${p.total} files` : `${fmtSize(p.received) || '0 MB'} of ${fmtSize(p.total)}`;
    } else if (p && p.received) right = fmtSize(p.received);
    label.append(el('span', null, (p && p.phase) || (kind === 'uninstall' ? 'Removing' : 'Starting')), el('span', null, right));
    const bar = el('div', `rg-bar${pct === null ? ' indeterminate' : ''}`);
    const fill = el('i');
    if (pct !== null) fill.style.width = `${pct}%`;
    bar.append(fill);
    wrap.append(label, bar);
    return wrap;
  }

  function button(label, cls, iconName, fn, disabled) {
    const b = el('button', `btn ${cls}`);
    b.type = 'button';
    if (iconName) b.append(icon(iconName, 16));
    b.append(el('span', null, label));
    b.disabled = !!disabled;
    b.addEventListener('click', fn);
    return b;
  }

  function actions(g, lib, outdated) {
    const row = el('div', 'mod-actions');
    if (g.broken) return row;
    const running = lib && state.running.has(lib.id);
    if (g.installed && lib) row.append(button(running ? 'Running' : 'Play', 'primary', 'play', () => launch(lib.id), running));
    if (!g.installed) row.append(button('Install', 'primary', 'download', () => act(g, 'install'), !!g.error));
    if (outdated) row.append(button(`Update to v${g.version}`, 'secondary', 'download', () => act(g, 'install'), !!g.error));
    if (g.installed && lib) row.append(button('In library', 'secondary', 'grid', () => showInLibrary(lib.id)));
    if (g.installed) row.append(button('Uninstall', 'danger', 'trash', () => act(g, 'uninstall')));
    if (g.pageUrl) row.append(button('Files', 'ghost', 'external', () => lp.openUrl(g.pageUrl)));
    return row;
  }

  function showInLibrary(id) {
    state.filter = 'all';
    state.query = '';
    $('#search').value = '';
    render();
    select(id, true);
  }

  async function act(g, kind) {
    if (kind === 'uninstall') {
      const ok = await confirmDialog({ title: `Uninstall ${g.name}?`, message: 'The game’s files are deleted from this PC. You can install it again any time.', confirmLabel: 'Uninstall', danger: true });
      if (!ok) return;
    }
    ui.busy.set(g.id, kind);
    ui.progress.set(g.id, null);
    renderView();
    const r = kind === 'install' ? await lp.installRepoGame(g.id) : await lp.uninstallRepoGame(g.id);
    ui.busy.delete(g.id);
    ui.progress.delete(g.id);
    if (r.games) ui.games = r.games;
    if (r.ok) toast(kind === 'install' ? `${g.name} is installed and in your library` : `${g.name} uninstalled`);
    else toast(r.error, true);
    renderView();
  }

  lp.onRepoGameProgress?.((id, info) => {
    if (!ui.busy.has(id)) return;
    ui.progress.set(id, info);
    // Update just this card's bar rather than rebuilding the grid on every chunk.
    if (state.filter === 'games') renderView();
  });

  $('#gameSearch').addEventListener('input', (e) => { ui.query = e.target.value; renderView(); });
  $('#gamesRefresh').addEventListener('click', () => load(true));

  return {
    render() {
      if (!ui.games && !ui.loading) load();
      renderView();
    },
    load,
    updateCount,
    clearSearch() { ui.query = ''; $('#gameSearch').value = ''; renderView(); },
  };
})();

// Fetch the list in the background once the app has started, so the sidebar count shows.
setTimeout(() => RepoGamesUI.load(), 1500);
