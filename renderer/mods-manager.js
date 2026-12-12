// Mod manager UI: details drawer, Installed view (Launchpad mods and manual BepInEx plugins),
// enable/disable, the update badge and Update all, the per-game BepInEx panel and the offline note.
(function () {
  const ui = {
    tab: 'browse', // 'browse' | 'installed'
    installed: new Map(), // gameId -> { gameId, gameName, folderFound, bepinex, mods, plugins }
    installedLoaded: false,
    checking: new Set(), // gameIds being looked up for the Installed view
    offline: null, // { at, error } when showing the cached mod list
    drawerId: null,
    readme: new Map(), // modId -> { status, text, base, error, offline }
    updating: false,
    busy: new Set(), // keys of rows/panels with an action in flight
  };

  const isOutdated = (m) => !m.broken && m.installedVersion && m.version && m.installedVersion !== m.version;
  const gameOf = gameById;
  const modById = (id) => (state.mods || []).find((m) => m.id === id);
  const folderName = (dir) => String(dir || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'Game folder';
  const winPath = (...parts) => parts.filter(Boolean).join('\\').replace(/\//g, '\\');
  const fmtBytes = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

  function button(label, cls, fn, opts = {}) {
    const b = el('button', `btn ${cls || ''}`.trim());
    b.type = 'button';
    if (opts.busy) b.append(el('span', 'spinner'));
    else if (opts.icon) b.append(icon(opts.icon, 15));
    if (label) b.append(el('span', null, label));
    b.disabled = !!opts.disabled;
    if (opts.title) b.dataset.tip = opts.title;
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(e); });
    return b;
  }

  function toggleSwitch(on, label, fn, disabled) {
    const s = el('button', `mm-switch${on ? ' on' : ''}`);
    s.type = 'button';
    s.setAttribute('role', 'switch');
    s.setAttribute('aria-checked', String(!!on));
    s.dataset.tip = label;
    s.setAttribute('aria-label', label);
    s.disabled = !!disabled;
    s.append(el('span'));
    s.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
    return s;
  }

  function section(title, ...children) {
    const s = el('section', 'md-section');
    s.append(el('h3', 'md-section-title', title), ...children);
    return s;
  }

  const rerender = () => render(); // also refreshes the nav badge

  // ---------- data ----------
  async function refreshInstalled() {
    const r = await lp.getInstalledMods(null);
    if (r.ok) {
      const map = new Map(r.games.map((g) => [g.gameId, g]));
      // keep a looked-up (empty) entry for the game picked in the filter
      const keep = state.modGame && gameOf(state.modGame) && !map.has(state.modGame) ? state.modGame : null;
      if (keep) {
        const one = await lp.getInstalledMods(keep);
        if (one.ok && one.games[0]) map.set(keep, one.games[0]);
      }
      ui.installed = map;
      ui.installedLoaded = true;
    }
    rerender();
  }

  async function lookupGame(gameId) {
    if (ui.checking.has(gameId)) return;
    ui.checking.add(gameId);
    const r = await lp.getInstalledMods(gameId);
    ui.checking.delete(gameId);
    if (r.ok && r.games[0]) ui.installed.set(gameId, r.games[0]);
    else ui.installed.set(gameId, null);
    rerender();
  }

  function updatesList() {
    return (state.mods || []).filter(isOutdated);
  }

  function installedCount(info) {
    return info ? info.mods.length + info.plugins.length : 0;
  }

  // ---------- actions ----------
  async function setModEnabled(id, enable, name) {
    const key = `mod:${id}`;
    ui.busy.add(key);
    rerender();
    const r = await lp.setModEnabled(id, enable);
    ui.busy.delete(key);
    if (r.ok) {
      state.mods = r.mods;
      toast(`${name} ${enable ? 'enabled' : 'disabled'}`);
    } else toast(r.error, true);
    await refreshInstalled();
  }

  async function setPluginEnabled(gameId, p, enable) {
    const key = `plugin:${gameId}:${p.rel}`;
    ui.busy.add(key);
    rerender();
    const r = await lp.setPluginEnabled(gameId, p.rel, enable);
    ui.busy.delete(key);
    if (r.ok) toast(`${p.name} ${enable ? 'enabled' : 'disabled'}`);
    else toast(r.error, true);
    await refreshInstalled();
  }

  async function updateAll() {
    const list = updatesList().filter((m) => m.gameId && !m.error && !state.busyMods.has(m.id));
    if (!list.length || ui.updating) return;
    ui.updating = true;
    const failed = [];
    for (const m of list) {
      state.busyMods.add(m.id);
      rerender();
      const r = await lp.installMod(m.id);
      state.busyMods.delete(m.id);
      if (r.ok) state.mods = r.mods;
      else failed.push(`${m.name}: ${r.error}`);
    }
    ui.updating = false;
    const done = list.length - failed.length;
    if (failed.length) toast(`Updated ${done} of ${list.length}. ${failed[0]}`, true);
    else toast(`Updated ${plural(done, 'mod')}`);
    await refreshInstalled();
  }

  async function openBep(gameId, what) {
    const r = await lp.openBepInEx(gameId, what);
    if (!r.ok) toast(r.error, true);
  }

  async function removeBep(info) {
    const n = info.plugins.length + info.mods.length;
    const ok = await confirmDialog({
      title: `Remove BepInEx from ${info.gameName}?`,
      message: 'This deletes the BepInEx folder and its loader files (winhttp.dll, doorstop_config.ini). ' +
        (n ? `Everything inside it goes too, including ${plural(n, 'installed mod')} and their settings and logs.` : 'Any plugins, settings and logs inside it go too.'),
      confirmLabel: 'Remove BepInEx',
      danger: true,
    });
    if (!ok) return;
    const key = `bep:${info.gameId}`;
    ui.busy.add(key);
    rerender();
    const r = await lp.removeBepInEx(info.gameId);
    ui.busy.delete(key);
    if (r.ok) {
      state.mods = r.mods;
      toast(`BepInEx removed from ${info.gameName}`);
    } else toast(r.error, true);
    await refreshInstalled();
  }

  // ---------- nav badge, hero pill, game cards ----------
  function updateBadge() {
    const nav = document.querySelector('.nav-item[data-filter="mods"]');
    if (nav) {
      let badge = nav.querySelector('.nav-badge');
      if (!badge) {
        badge = el('i', 'nav-badge');
        (nav.querySelector('span') || nav).append(badge);
      }
      const n = updatesList().length;
      badge.textContent = n || '';
      badge.hidden = !n;
      badge.dataset.tip = n ? `${plural(n, 'update')} available` : '';
    }
    if (state.filter !== 'mods' && ui.drawerId) closeDetails();
  }

  function gameSummary(gameId) {
    const avail = (state.mods || []).filter((m) => m.gameId === gameId && !m.broken);
    const info = ui.installed.get(gameId);
    const installed = info ? installedCount(info) : avail.filter((m) => m.installedVersion).length;
    const updates = avail.filter(isOutdated).length;
    return { avail: avail.length, installed, updates, bepinex: !!(info && info.bepinex && info.bepinex.installed) };
  }

  function heroPill(g) {
    const s = gameSummary(g.id);
    if (!s.avail && !s.installed && !s.bepinex) return null;
    const label = s.updates ? plural(s.updates, 'update')
      : s.installed ? `${s.installed} installed`
      : s.avail ? `${s.avail} available`
      : 'BepInEx only';
    const b = el('button', 'pill mods', label);
    b.type = 'button';
    b.dataset.tip = [s.avail && `${plural(s.avail, 'mod')} available`, s.installed && `${s.installed} installed`, s.updates && plural(s.updates, 'update')].filter(Boolean).join(', ') || 'Manage mods';
    b.addEventListener('click', () => {
      ui.tab = s.installed || (!s.avail && s.bepinex) ? 'installed' : 'browse';
      showModsFor(g.id);
    });
    return b;
  }

  function decorateCard(art, g) {
    const s = gameSummary(g.id);
    if (!s.installed) return;
    const tag = el('span', `card-mods${s.updates ? ' has-update' : ''}`, s.updates ? 'Mod update' : plural(s.installed, 'mod'));
    tag.dataset.tip = `${plural(s.installed, 'mod')} installed${s.updates ? `, ${plural(s.updates, 'update')} available` : ''}`;
    art.append(tag);
  }

  function extraGames() {
    const out = [];
    for (const info of ui.installed.values())
      if (info && (installedCount(info) || (info.bepinex && info.bepinex.folder))) out.push([info.gameId, info.gameName]);
    return out;
  }

  // ---------- Mods view: tabs, update all, offline note ----------
  function renderTab() {
    const tabs = document.querySelectorAll('#modsTabs [data-tab]');
    let total = 0;
    for (const info of ui.installed.values()) total += installedCount(info);
    tabs.forEach((t) => {
      t.classList.toggle('active', t.dataset.tab === ui.tab);
      t.setAttribute('aria-selected', t.dataset.tab === ui.tab);
      if (t.dataset.tab === 'installed') t.querySelector('b').textContent = total || '';
    });

    const ups = updatesList();
    const ua = $('#modsUpdateAll');
    ua.hidden = !ups.length;
    ua.disabled = ui.updating || state.modsLoading;
    ua.replaceChildren(ui.updating ? el('span', 'spinner') : icon('download', 16), el('span', null, ui.updating ? 'Updating…' : `Update all (${ups.length})`));

    if (ui.offline) {
      const note = el('span', 'mods-offline', `Offline. Showing the list from ${timeAgo(ui.offline.at) || 'earlier'}.`);
      note.dataset.tip = ui.offline.error || '';
      $('#modsSub').append(note);
    }
    $('#modSearch').placeholder = ui.tab === 'installed' ? 'Search installed mods' : 'Search mods';

    if (ui.drawerId) renderDrawer();

    const installedTab = ui.tab === 'installed';
    $('#modsGrid').hidden = installedTab;
    $('#modsInstalled').hidden = !installedTab;
    if (!installedTab) return false;
    $('#modsEmpty').hidden = true;
    renderInstalled();
    return true;
  }

  // ---------- Installed view ----------
  function renderInstalled() {
    const wrap = $('#modsInstalled');
    const q = state.modQuery.trim().toLowerCase();
    const msg = (opts) => { const box = el('div', 'mm-empty'); UI.emptyState(box, opts); wrap.replaceChildren(box); };
    const loading = (text) => { const box = el('div', 'mm-loading'); box.append(el('span', 'spinner'), el('span', null, text)); wrap.replaceChildren(box); };
    const toBrowse = { label: 'Browse mods', icon: 'puzzle', onClick: () => { ui.tab = 'browse'; renderMods(); } };

    if (state.modGame) {
      const game = gameOf(state.modGame);
      if (!game) return msg({ icon: 'gamepad', title: 'Game not installed', text: 'Install the game first. Its mods will show up here.' });
      if (!ui.installed.has(state.modGame)) { lookupGame(state.modGame); return loading('Checking the game folder…'); }
      const info = ui.installed.get(state.modGame);
      if (!info) return msg({ icon: 'alert', tone: 'error', title: 'Couldn’t read the game folder', text: 'Check that the game is still installed, then rescan your library.' });
      return wrap.replaceChildren(gameBlock(info, q));
    }
    if (!ui.installedLoaded) return loading('Checking your games…');
    const games = [...ui.installed.values()].filter((i) => i && (installedCount(i) || (i.bepinex && i.bepinex.folder)));
    if (!games.length)
      return msg({ icon: 'puzzle', title: 'No mods installed', text: 'Mods you install from Browse, and BepInEx plugins you add to a game yourself, show up here.', action: toBrowse });
    const blocks = games.map((i) => gameBlock(i, q)).filter(Boolean);
    if (!blocks.length) return msg({ icon: 'search', title: 'No matches', text: 'No installed mods match your search.', action: { label: 'Clear search', icon: 'x', onClick: () => { $('#modSearch').value = ''; state.modQuery = ''; renderMods(); } } });
    wrap.replaceChildren(...blocks);
  }

  function gameBlock(info, q) {
    const game = gameOf(info.gameId);
    const match = (...s) => !q || s.join(' ').toLowerCase().includes(q);
    const mods = info.mods.filter((m) => match(m.name, m.id));
    const plugins = info.plugins.filter((p) => match(p.name, p.rel));
    if (q && !mods.length && !plugins.length && !match(info.gameName)) return null;

    const block = el('section', 'mm-game');
    const head = el('div', 'mm-game-head');
    const cover = el('div', 'mm-game-cover');
    const cov = game && coverUrls(game)[0];
    const art = cov || (game && game.icon);
    if (art) { const i = el('img'); i.src = art; i.onerror = () => i.remove(); cover.append(i); if (!cov) cover.classList.add('icon'); }
    const title = el('div', 'mm-game-title');
    title.append(el('h2', null, info.gameName));
    const n = installedCount(info);
    const enabled = info.mods.filter((m) => m.enabled).length + info.plugins.filter((p) => p.enabled).length;
    title.append(el('p', null, n ? `${n} installed${enabled < n ? ` · ${n - enabled} disabled` : ''}` : 'No mods installed'));
    const tools = el('div', 'mm-game-tools');
    if ((state.mods || []).some((m) => m.gameId === info.gameId))
      tools.append(button('Browse mods', 'secondary small', () => { ui.tab = 'browse'; state.modGame = info.gameId; renderMods(); }, { icon: 'puzzle' }));
    if (info.folderFound) tools.append(button('Install folder', 'secondary small', () => lp.openFolder(info.gameId), { icon: 'folder' }));
    head.append(cover, title, tools);
    block.append(head);

    if (!info.folderFound) {
      block.append(el('div', 'mm-note', 'Couldn’t find this game’s install folder. Rescan your library and try again.'));
      return block;
    }
    block.append(bepPanel(info));

    const list = el('div', 'mm-list');
    for (const m of mods) list.append(modRow(info, m));
    for (const p of plugins) list.append(pluginRow(info, p));
    if (list.childElementCount) block.append(list);
    else if (!n) block.append(el('div', 'mm-note', 'No mods installed for this game.'));
    return block;
  }

  function bepPanel(info) {
    const b = info.bepinex || {};
    const busy = ui.busy.has(`bep:${info.gameId}`);
    const p = el('div', `mm-bep${b.installed ? ' ok' : ''}`);
    const left = el('div', 'mm-bep-info');
    const head = el('div', 'mm-bep-title');
    head.append(el('b', null, 'BepInEx'));
    head.append(el('span', `badge ${b.installed ? 'success' : b.folder ? 'warning' : ''}`,
      b.installed ? `Installed${b.version ? ` · v${b.version}` : ''}` : b.folder ? 'Incomplete install' : 'Not installed'));
    left.append(head);
    left.append(el('p', null,
      b.installed
        ? `Mod loader for Unity games.${b.version && b.versionFrom === 'log' ? ' Version read from LogOutput.log.' : ''}${b.loader ? '' : ' winhttp.dll is missing, so it may not load.'}`
        : b.folder
          ? 'A BepInEx folder exists but its core files are missing.'
          : 'Not needed unless a mod asks for it. Launchpad sets it up automatically when you install one (Unity games only).'));
    p.append(left);
    if (b.folder) {
      const acts = el('div', 'mm-bep-actions');
      acts.append(
        button('Plugins folder', 'ghost small', () => openBep(info.gameId, 'plugins'), { disabled: !b.hasPlugins }),
        button('Open log', 'ghost small', () => openBep(info.gameId, 'log'), { disabled: !b.hasLog, title: b.hasLog ? 'BepInEx\\LogOutput.log' : 'No log yet. Start the game once.' }),
        button('Mod settings', 'ghost small', () => ConfigUI.open(info.gameId), { icon: 'settings', disabled: !b.hasConfig, title: b.hasConfig ? 'Edit the mods’ config files' : 'No configs yet. Start the game once with mods installed.' }),
        button(busy ? 'Removing…' : 'Remove BepInEx', 'ghost small danger', () => removeBep(info), { disabled: busy, busy })
      );
      p.append(acts);
    }
    return p;
  }

  function modRow(info, im) {
    const m = modById(im.id);
    const busy = ui.busy.has(`mod:${im.id}`) || state.busyMods.has(im.id);
    const row = el('div', `mm-row${im.enabled ? '' : ' off'}`);
    row.append(toggleSwitch(im.enabled, im.enabled ? 'Disable' : 'Enable', () => setModEnabled(im.id, !im.enabled, im.name), busy));
    row.append(rowThumb(m && m.imageUrl ? [lpImg(m.imageUrl)] : []));

    const main = el('div', 'mm-row-main');
    const name = el(im.inRepo ? 'button' : 'span', 'mm-row-name', im.name);
    if (im.inRepo) { name.type = 'button'; name.dataset.tip = 'Details'; name.addEventListener('click', () => openDetails(im.id)); }
    main.append(name);
    const sub = el('div', 'mm-row-sub');
    sub.append(el('span', 'mm-src', 'Launchpad'));
    if (im.version) sub.append(el('span', null, `v${im.version}`));
    const outdated = im.latest && im.version && im.latest !== im.version;
    if (outdated) sub.append(el('span', 'mm-update', `v${im.latest} available`));
    if (!im.enabled) sub.append(el('span', 'mm-muted', 'Disabled'));
    if (!im.inRepo) sub.append(el('span', 'mm-muted', state.mods && !ui.offline ? 'No longer in the mod repo' : 'Not in the loaded mod list'));
    sub.append(el('span', 'mm-muted', plural(im.files.length, 'file')));
    main.append(sub);
    row.append(main);

    const acts = el('div', 'mm-row-actions');
    if (info.bepinex && info.bepinex.hasConfig)
      acts.append(button('', 'icon subtle small', () => ConfigUI.open(info.gameId, { hint: im.name }), { icon: 'settings', title: 'Settings' }));
    if (outdated && m && m.gameId)
      acts.append(button(state.busyMods.has(im.id) ? 'Updating…' : 'Update', 'primary small', () => modAction(m, 'install'), { disabled: busy || ui.updating, busy: state.busyMods.has(im.id), icon: 'download' }));
    acts.append(button('Uninstall', 'ghost small danger', () => modAction(m || { id: im.id, name: im.name, gameName: info.gameName }, 'uninstall'), { disabled: busy }));
    row.append(acts);
    return row;
  }

  function rowThumb(urls) {
    const box = el('span', 'mm-row-thumb');
    const fb = () => { box.classList.add('empty'); box.replaceChildren(icon('puzzle', 16)); };
    if (urls.length) box.append(artImg(urls, fb)); else fb();
    box.setAttribute('aria-hidden', 'true');
    return box;
  }

  function pluginRow(info, p) {
    const busy = ui.busy.has(`plugin:${info.gameId}:${p.rel}`);
    const row = el('div', `mm-row${p.enabled ? '' : ' off'}`);
    row.append(toggleSwitch(p.enabled, p.enabled ? 'Disable' : 'Enable', () => setPluginEnabled(info.gameId, p, !p.enabled), busy));
    const pluginName = p.name.replace(/\.dll$/i, '');
    row.append(rowThumb([]));
    const main = el('div', 'mm-row-main');
    main.append(el('span', 'mm-row-name', p.name.replace(/\.dll$/i, '')));
    const sub = el('div', 'mm-row-sub');
    sub.append(el('span', 'mm-src manual', 'Manual'));
    if (!p.enabled) sub.append(el('span', 'mm-muted', 'Disabled'));
    const shown = p.enabled ? p.rel : p.rel.replace(/\.disabled$/i, '');
    sub.append(el('span', 'mm-path', `BepInEx\\plugins\\${shown}`));
    if (p.size) sub.append(el('span', 'mm-muted', fmtBytes(p.size)));
    main.append(sub);
    row.append(main);
    const pacts = el('div', 'mm-row-actions');
    if (info.bepinex && info.bepinex.hasConfig)
      pacts.append(button('', 'icon subtle small', () => ConfigUI.open(info.gameId, { hint: pluginName }), { icon: 'settings', title: 'Settings' }));
    row.append(pacts);
    return row;
  }

  // ---------- details drawer ----------
  async function openDetails(id) {
    const m = modById(id);
    if (!m) return;
    ui.drawerId = id;
    if ($('#modDrawerBack').hidden) {
      drawerFocus = document.activeElement;
      // the drawer owns the keyboard and controller while it's open
      const keys = UI.ownKeys((e) => { if (e.key === 'Escape') { e.preventDefault(); closeDetails(); } });
      const pad = UI.padScope('drawer', {
        back: closeDetails,
        up: () => $('#modDrawer').scrollBy({ top: -160, behavior: 'smooth' }),
        down: () => $('#modDrawer').scrollBy({ top: 160, behavior: 'smooth' }),
      });
      releaseDrawer = () => { keys(); pad(); };
    }
    $('#modDrawerBack').hidden = false;
    renderDrawer();
    $('#modDrawer').scrollTop = 0;
    $('#modDrawer').focus();
    const cached = ui.readme.get(id);
    if (m.broken || (cached && cached.status !== 'error')) return;
    ui.readme.set(id, { status: 'loading' });
    renderDrawer();
    const r = await lp.getModReadme(id);
    ui.readme.set(id, r.ok
      ? { status: r.text == null ? 'none' : 'ok', text: r.text, base: r.base, offline: r.offline }
      : { status: 'error', error: r.error });
    if (ui.drawerId === id) renderDrawer();
  }

  let releaseDrawer = null, drawerFocus = null;
  function closeDetails() {
    ui.drawerId = null;
    if ($('#modDrawerBack').hidden) return;
    $('#modDrawerBack').hidden = true;
    releaseDrawer?.();
    releaseDrawer = null;
    if (drawerFocus?.isConnected) drawerFocus.focus({ preventScroll: true });
  }

  function renderDrawer() {
    const m = modById(ui.drawerId);
    if (!m) return closeDetails();
    const d = $('#modDrawer');
    const keepScroll = d.scrollTop;
    const game = gameOf(m.gameId);
    const busy = state.busyMods.has(m.id) || ui.busy.has(`mod:${m.id}`);
    const outdated = isOutdated(m);

    // header art
    const hero = el('div', 'md-hero');
    const urls = [m.imageUrl, ...(game ? [...heroUrls(game), ...coverUrls(game)] : [])].filter(Boolean);
    if (urls.length) {
      const img = el('img');
      let i = 0;
      img.onerror = () => { if (++i < urls.length) img.src = urls[i]; else img.replaceWith(makeFallback({ name: m.name, icon: game?.icon })); };
      img.src = urls[0];
      hero.append(img);
    } else hero.append(makeFallback({ name: m.name, icon: game?.icon }));
    if (m.category) hero.append(el('span', 'mod-cat', m.category));
    const close = button('', 'icon subtle md-close', closeDetails, { icon: 'x', title: 'Close (Esc)' });
    close.setAttribute('aria-label', 'Close details');
    hero.append(close);

    const body = el('div', 'md-body');
    const h = el('h2', null, m.name);
    if (m.version) h.append(el('small', null, `v${m.version}`));
    const forLine = el('div', 'md-for');
    forLine.append(document.createTextNode('for '), el('b', null, m.gameName));
    if (!m.broken && !game) forLine.append(el('span', 'no', 'not installed'));
    if (m.author) forLine.append(el('span', 'md-dot', '·'), el('span', null, `by ${m.author}`));
    body.append(h, forLine);

    // status
    const status = el('div', 'md-status');
    if (m.installedVersion) {
      status.append(el('span', `badge ${m.disabled ? 'warning' : 'success'}`, m.disabled ? 'Disabled' : 'Installed'));
      status.append(el('span', null, `v${m.installedVersion} installed`));
      if (outdated) status.append(el('span', 'mm-update', `v${m.version} available`));
    } else status.append(el('span', 'badge', 'Not installed'));
    body.append(status);

    // actions
    const acts = el('div', 'md-actions');
    if (!m.broken) {
      const needsSetup = m.needsBepInEx && !m.bepinexReady;
      if (!m.installedVersion)
        acts.append(button(busy ? (needsSetup ? 'Setting up BepInEx…' : 'Installing…') : 'Install', 'primary', () => modAction(m, 'install'), { disabled: busy || !game || !!m.error, busy, icon: 'download' }));
      else if (outdated)
        acts.append(button(busy ? 'Updating…' : `Update to v${m.version}`, 'primary', () => modAction(m, 'install'), { disabled: busy || !game || !!m.error, busy, icon: 'download' }));
      if (m.installedVersion) {
        acts.append(button(m.disabled ? 'Enable' : 'Disable', 'secondary', () => setModEnabled(m.id, m.disabled, m.name), { disabled: busy }));
        if (game) acts.append(button('Settings', 'secondary', () => ConfigUI.open(m.gameId, { hint: m.name }), { icon: 'settings', title: 'Edit this mod’s config file' }));
        acts.append(button('Uninstall', 'secondary danger', () => modAction(m, 'uninstall'), { disabled: busy, icon: 'trash' }));
      }
      if (m.link) acts.append(button('Website', 'ghost', () => lp.openUrl(m.link), { icon: 'external-link' }));
    }
    if (m.pageUrl) acts.append(button('GitHub', 'ghost', () => lp.openUrl(m.pageUrl), { icon: 'external-link' }));
    body.append(acts);
    if (m.error) body.append(el('div', 'mod-err', m.error));
    if (!m.broken && !game) body.append(el('p', 'md-note', `Install ${m.gameName} to use this mod.`));

    if (m.description) body.append(section('About', el('p', 'md-desc', m.description)));

    // requirements
    if (!m.broken) {
      const req = el('ul', 'md-req');
      const li = (label, value, cls) => {
        const x = el('li', cls);
        x.append(el('span', null, label), el('b', null, value));
        req.append(x);
      };
      li('Game', game ? `${m.gameName} (installed)` : `${m.gameName} (not installed)`, game ? 'ok' : 'warn');
      if (m.needsBepInEx)
        li('Mod loader', m.bepinexReady ? 'BepInEx 5 (installed)' : game ? 'BepInEx 5 (set up automatically on install)' : 'BepInEx 5', m.bepinexReady ? 'ok' : 'warn');
      if (m.requires && !/^\s*bepinex[\s\d.x]*$/i.test(m.requires)) li('Also needs', m.requires, 'warn');
      body.append(section('Requirements', req));
    }

    // files
    if (m.files && m.files.length) {
      const table = el('div', 'md-files');
      const root = game ? folderName(game.installDir) : 'Game folder';
      for (const f of m.files) {
        const r = el('div', 'md-file');
        r.append(el('code', 'md-file-name', f));
        const dest = winPath(root, m.installPath, f);
        r.append(el('span', 'md-file-dest', `→ ${dest}${m.installedVersion && m.disabled ? '.disabled' : ''}`));
        r.dataset.tip = game ? winPath(game.installDir, m.installPath, f) : dest;
        table.append(r);
      }
      const note = el('p', 'md-note', m.installPath ? `Goes in ${winPath(m.installPath)}` : 'Goes in the game’s main folder');
      body.append(section(`Files (${m.files.length})`, table, note));
    }

    // README
    if (!m.broken) {
      const rd = ui.readme.get(m.id);
      let content;
      if (!rd || rd.status === 'loading') { content = el('p', 'md-note mm-loading-inline'); content.append(el('span', 'spinner'), el('span', null, 'Loading README…')); }
      else if (rd.status === 'none') content = el('p', 'md-note', 'This mod has no README.');
      else if (rd.status === 'error') content = el('p', 'mod-err', rd.error);
      else {
        content = el('div', 'md-readme');
        content.append(renderMarkdown(rd.text, { base: rd.base, onLink: (u) => lp.openUrl(u) }));
        if (rd.offline) content.prepend(el('p', 'md-note', 'Offline: showing a saved copy.'));
      }
      body.append(section('README', content));
    }

    // details
    const facts = el('dl', 'md-facts');
    const fact = (k, v) => { if (v) facts.append(el('dt', null, k), el('dd', null, v)); };
    fact('Author', m.author);
    fact('Category', m.category);
    fact('Version', m.version && `v${m.version}`);
    fact('Installed', m.installedVersion && `v${m.installedVersion}${m.disabled ? ' (disabled)' : ''}`);
    fact('Loader', m.loader);
    fact('Tags', (m.tags || []).join(', '));
    fact('Repo folder', m.id);
    body.append(section('Details', facts));

    d.replaceChildren(hero, body);
    d.scrollTop = keepScroll;
  }

  // ---------- wiring ----------
  document.querySelectorAll('#modsTabs [data-tab]').forEach((t) =>
    t.addEventListener('click', () => { ui.tab = t.dataset.tab; renderMods(); })
  );
  $('#modsUpdateAll').addEventListener('click', updateAll);
  $('#modDrawerBack').addEventListener('mousedown', (e) => { if (e.target.id === 'modDrawerBack') closeDetails(); });

  window.ModsUI = {
    ui,
    onModsLoaded(r) {
      ui.offline = r && r.ok && r.offline ? { at: r.cachedAt, error: r.error } : null;
      refreshInstalled();
    },
    refreshInstalled,
    updateBadge,
    heroPill,
    decorateCard,
    gameSummary,
    extraGames,
    renderTab,
    openDetails,
    closeDetails,
    updateAll,
    setTab(tab) { ui.tab = tab; },
  };
})();
