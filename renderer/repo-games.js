// Games view: the catalog of games published in the repo (folders with a game.json; see lib/repo-games.js).
// Install downloads a game into %LOCALAPPDATA%\Launchpad\Games; installed games also join the library.
const RepoGamesUI = (() => {
  const ui = { games: null, loading: false, error: '', offline: null, query: '', busy: new Map(), progress: new Map(), open: new Set(), featured: null };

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
    sub.replaceChildren(document.createTextNode('Catalog from '));
    const a = el('a', 'link', repoName());
    a.href = '#';
    a.addEventListener('click', (e) => { e.preventDefault(); lp.openUrl(`https://github.com/${repoName()}`); });
    sub.append(a);
    if (ui.offline) sub.append(el('span', 'mods-offline', `Offline, list from ${timeAgo(ui.offline.at) || 'earlier'}`));
    $('#gamesRefresh').disabled = ui.loading;

    const q = ui.query.trim().toLowerCase();
    const list = (ui.games || [])
      .filter((g) => !q || [g.name, g.description, g.genre, g.author, ...(g.tags || [])].join(' ').toLowerCase().includes(q))
      .sort((x, y) => (!!y.installed - !!x.installed) || x.name.localeCompare(y.name));
    // The game the user picked from the grid takes the banner.
    const fi = list.findIndex((g) => g.id === ui.featured);
    if (fi > 0) list.unshift(...list.splice(fi, 1));

    const grid = $('#gamesGrid');
    grid.className = list.length ? 'rg-store' : '';
    if (list.length) {
      grid.replaceChildren(hero(list[0]));
      if (list.length > 1) {
        grid.append(el('h2', 'rg-section', 'More from the catalog'));
        const g = el('div', 'rg-grid');
        g.append(...list.slice(1).map(card));
        grid.append(g);
      } else if (!q) grid.append(publishTip());
    } else grid.replaceChildren();
    const empty = $('#gamesEmpty');
    empty.hidden = list.length > 0;
    if (list.length) return;
    if (ui.loading && !ui.games) UI.emptyState(empty, { icon: 'refresh', title: 'Loading the catalog', text: 'Reading the game list from GitHub.' });
    else if (ui.error) UI.emptyState(empty, { icon: 'alert', tone: 'danger', title: 'Couldn’t load the catalog', text: ui.error, action: { label: 'Try again', icon: 'refresh', onClick: () => load(true) } });
    else if (q) UI.emptyState(empty, { icon: 'search', title: 'No matches', text: `No games match “${ui.query}”.` });
    else UI.emptyState(empty, { icon: 'gamepad', title: 'The catalog is empty', text: 'Add a folder with a game.json to the repo, then refresh.', action: { label: 'Open the repo', icon: 'external-link', onClick: () => lp.openUrl(`https://github.com/${repoName()}`) } });
  }

  function card(g) {
    const c = el('div', 'mod-card rg-card');
    if (ui.open.has(g.id)) c.classList.add('open');
    c.addEventListener('click', (e) => {
      if (e.target.closest('button, a')) return;
      ui.featured = g.id;
      renderView();
      $('#gamesWrap').scrollTo({ top: 0, behavior: 'smooth' });
    });
    const lib = state.games.find((x) => x.id === g.libraryId);

    const thumb = el('div', 'mod-thumb');
    const src = artSrc(g, lib);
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
    const bits = [];
    if (g.genre) bits.push(g.genre);
    else if (g.author) bits.push(`By ${g.author}`);
    if (lib && lib.size) bits.push(fmtSize(lib.size));
    if (lib && lib.lastPlayed) bits.push(`Played ${timeAgo(lib.lastPlayed)}`);
    else if (g.tags && g.tags.length) bits.push(g.tags.slice(0, 3).map(cap).join(', '));
    if (bits.length) body.append(el('div', 'mod-meta rg-meta', bits.join(' · ')));
    if (g.error) body.append(el('div', 'mod-err', g.error));

    const prog = ui.progress.get(g.id);
    if (ui.busy.has(g.id) && prog !== undefined) body.append(progressBar(ui.busy.get(g.id), prog));
    else body.append(actions(g, lib, outdated));
    c.append(thumb, body);
    return c;
  }

  function publishTip() {
    const tip = el('div', 'rg-tip');
    const ico = el('span', 'rg-tip-ico');
    ico.append(icon('plus', 18));
    const text = el('div', 'rg-tip-text');
    text.append(el('b', null, 'Add more games'), el('span', null, 'Put a folder with a game.json in the repo and it shows up here for everyone.'));
    const open = button('Open the repo', 'secondary small', 'external-link', () => lp.openUrl(`https://github.com/${repoName()}`));
    tip.append(ico, text, open);
    return tip;
  }

  function artSrc(g, lib) {
    return g.imageUrl ? lpImg(g.imageUrl) : (lib ? [...heroUrls(lib), ...headerUrls(lib)][0] : null);
  }

  // Featured banner for the first game, with a details strip so a one-game catalog still reads as a store page.
  function hero(g) {
    const lib = state.games.find((x) => x.id === g.libraryId);
    const outdated = g.installed && g.version && g.installedVersion !== g.version;
    const wrap = el('article', 'rg-hero');
    const art = el('div', 'rg-hero-art');
    const src = artSrc(g, lib);
    const fallback = () => art.prepend(makeFallback({ name: g.name }));
    if (src) {
      const img = el('img');
      img.alt = '';
      img.onerror = () => { img.remove(); fallback(); };
      img.src = src;
      art.append(img);
    } else fallback();

    const info = el('div', 'rg-hero-info');
    const eyebrow = el('div', 'rg-eyebrow');
    eyebrow.append(el('span', null, 'Featured'));
    if (g.genre) eyebrow.append(el('span', 'rg-eyebrow-dim', g.genre));
    if (g.installed) eyebrow.append(el('span', `rg-state${outdated ? ' update' : ''}`, outdated ? 'Update available' : 'Installed'));
    info.append(eyebrow, el('h2', 'rg-hero-title', g.name));
    if (g.description) info.append(el('p', 'rg-hero-desc', g.description));
    if (g.error) info.append(el('div', 'mod-err', g.error));
    const prog = ui.progress.get(g.id);
    if (ui.busy.has(g.id) && prog !== undefined) info.append(progressBar(ui.busy.get(g.id), prog));
    else {
      const row = actions(g, lib, outdated);
      row.classList.add('rg-hero-actions');
      for (const b of row.querySelectorAll('.btn:not(.icon)')) b.classList.remove('small');
      if (g.pageUrl) {
        const files = button('View files', 'glass', 'external-link', () => lp.openUrl(g.pageUrl));
        row.insertBefore(files, row.querySelector('.rg-more-btn'));
      }
      info.append(row);
    }
    art.append(info);

    const facts = el('dl', 'rg-facts');
    const fact = (k, v) => { if (!v) return; const d = el('div'); d.append(el('dt', null, k), el('dd', null, v)); facts.append(d); };
    fact('Version', g.version && (outdated ? `v${g.installedVersion} → v${g.version}` : `v${g.version}`));
    fact('Size', lib && lib.size ? fmtSize(lib.size) : '');
    fact('Developer', g.author);
    fact('Last played', lib && lib.lastPlayed ? cap(timeAgo(lib.lastPlayed)) : (g.installed ? 'Not yet' : ''));
    fact('Tags', (g.tags || []).slice(0, 4).map(cap).join(', '));
    fact('Status', g.installed ? 'In your library' : 'Not installed');
    wrap.append(art);
    if (facts.childElementCount) wrap.append(facts);
    return wrap;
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

  // One primary action per card; everything else lives in the overflow menu.
  function actions(g, lib, outdated) {
    const row = el('div', 'mod-actions rg-actions');
    if (g.broken) return row;
    const running = lib && state.running.has(lib.id);
    if (g.installed && lib) row.append(button(running ? 'Running' : 'Play', 'primary', 'play', () => launch(lib.id), running));
    else if (g.installed) row.append(button('Reinstall', 'primary', 'download', () => act(g, 'install'), !!g.error));
    else row.append(button('Install', 'primary', 'download', () => act(g, 'install'), !!g.error));
    if (outdated) row.append(button(`Update to v${g.version}`, 'ghost', 'download', () => act(g, 'install'), !!g.error));

    const items = [
      g.installed && lib && { label: 'Show in library', icon: 'grid', onSelect: () => showInLibrary(lib.id) },
      g.pageUrl && { label: 'View files on GitHub', icon: 'external-link', onSelect: () => lp.openUrl(g.pageUrl) },
      g.installed && 'sep',
      g.installed && { label: 'Uninstall', icon: 'trash', danger: true, onSelect: () => act(g, 'uninstall') },
    ].filter(Boolean);
    if (items.length && items[0] === 'sep') items.shift();
    if (items.length) {
      const more = el('button', 'btn icon subtle rg-more-btn');
      more.type = 'button';
      more.dataset.tip = 'More';
      more.setAttribute('aria-label', `More options for ${g.name}`);
      more.append(icon('more', 18));
      more.addEventListener('click', (e) => { e.stopPropagation(); UI.openMenu(items, { anchor: more }); });
      row.append(more);
    }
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

registerView('games', {
  el: $('#gamesView'),
  render: () => RepoGamesUI.render(),
  onKey(e) {
    const a = document.activeElement;
    if (a === $('#gameSearch') && e.key === 'Escape') { RepoGamesUI.clearSearch(); $('#gameSearch').blur(); }
    else if (!isTyping(a) && !e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1 && e.key !== ' ' && e.key !== '?') $('#gameSearch').focus();
  },
});

// Fetch the list in the background once the app has started, so the sidebar count shows.
setTimeout(() => RepoGamesUI.load(), 1500);
