// Settings view. Uses renderer.js globals; app-level settings go through lp.shell.
const settingsUi = { built: false, info: null, refs: {} };

function setRow(title, help, ...controls) {
  const row = el('div', 'set-row');
  const text = el('div', 'set-text');
  text.append(el('div', 'set-title', title));
  if (help) text.append(el('div', 'set-help', help));
  const ctl = el('div', 'set-control');
  ctl.append(...controls);
  row.append(text, ctl);
  return row;
}

function setGroup(title, ...rows) {
  const g = el('section', 'set-group');
  g.append(el('h2', 'section-title', title));
  const card = el('div', 'set-card');
  card.append(...rows);
  g.append(card);
  return g;
}

function setSwitch(label, onChange) {
  const wrap = el('label', 'switch');
  const input = el('input');
  input.type = 'checkbox';
  input.setAttribute('role', 'switch');
  input.setAttribute('aria-label', label);
  input.addEventListener('change', () => onChange(input.checked, input));
  wrap.append(input, el('span', 'switch-track'));
  return { wrap, input };
}

function setButton(label, cls, fn, iconName) {
  const b = el('button', `btn ${cls || 'secondary'}`.trim());
  b.type = 'button';
  if (iconName) b.append(icon(iconName, 16));
  b.append(el('span', null, label));
  b.setLabel = (text) => { b.lastChild.textContent = text; };
  b.addEventListener('click', fn);
  return b;
}

function setSegmented(name, options, onChange) {
  const wrap = el('div', 'segmented');
  wrap.setAttribute('role', 'radiogroup');
  const inputs = {};
  for (const [value, label] of options) {
    const l = el('label');
    const i = el('input');
    i.type = 'radio';
    i.name = name;
    i.value = value;
    i.addEventListener('change', () => i.checked && onChange(value));
    l.append(i, el('span', null, label));
    wrap.append(l);
    inputs[value] = i;
  }
  return { wrap, inputs };
}

const hotkeyLabel = (acc) => acc.replace(/Control/g, 'Ctrl').split('+').join(' + ');

// Round accent swatches; 'system' follows the Windows accent and hides when it's unknown.
function accentPicker() {
  const wrap = el('div', 'set-swatches');
  wrap.setAttribute('role', 'radiogroup');
  wrap.setAttribute('aria-label', 'Accent color');
  const buttons = {};
  for (const [id, a] of Object.entries(Theme.ACCENTS)) {
    const b = el('button', 'set-swatch');
    b.type = 'button';
    b.dataset.tip = id === 'system' ? 'Windows accent' : a.name;
    b.setAttribute('aria-label', b.dataset.tip);
    b.setAttribute('role', 'radio');
    b.addEventListener('click', async () => {
      Theme.apply(id);
      sync();
      await lp.setSetting('accent', id);
    });
    buttons[id] = b;
    wrap.append(b);
  }
  function sync() {
    for (const [id, b] of Object.entries(buttons)) {
      const hex = Theme.hexOf(id);
      b.hidden = !hex;
      if (hex) b.style.setProperty('--sw', hex);
      const on = Theme.current === id;
      b.classList.toggle('selected', on);
      b.setAttribute('aria-checked', String(on));
    }
  }
  sync();
  return { wrap, sync };
}

function buildSettings() {
  const view = $('#settingsView');
  const r = settingsUi.refs;

  r.accent = accentPicker();

  r.login = setSwitch('Start with Windows', async (on, input) => {
    input.disabled = true;
    const now = await lp.shell.setLoginItem(on);
    input.checked = now;
    input.disabled = false;
    if (now !== on) toast('Windows didn’t accept the change. Check Startup apps in Windows Settings.', true);
  });
  r.minimize = setSwitch('Minimize when launching a game', (on) => lp.setSetting('minimizeOnLaunch', on));
  r.close = setSegmented('closeAction', [['quit', 'Quit'], ['tray', 'Keep running in tray']], (v) => lp.shell.setCloseAction(v));
  r.close.wrap.setAttribute('aria-label', 'When closing the window');

  r.hotkey = el('select', 'set-select');
  r.hotkey.setAttribute('aria-label', 'Show or hide shortcut');
  r.hotkeyMsg = el('div', 'set-msg');
  r.hotkey.addEventListener('change', async () => {
    const acc = r.hotkey.value;
    const res = await lp.shell.setHotkey(acc);
    showMsg(r.hotkeyMsg, res.ok ? (acc ? `Press ${hotkeyLabel(acc)} anywhere to show or hide Launchpad.` : '') : res.error, !res.ok);
    if (!res.ok) r.hotkey.value = '';
  });
  const hotkeyRow = setRow('Show or hide shortcut', 'Global shortcut that works from any app.', r.hotkey);
  hotkeyRow.querySelector('.set-text').append(r.hotkeyMsg);
  UI.dropdown(r.hotkey);

  r.rescan = setButton('Rescan now', 'secondary', async () => {
    r.rescan.disabled = true;
    r.rescan.setLabel('Scanning…');
    await rescan();
    r.rescan.disabled = false;
    r.rescan.setLabel('Rescan now');
  }, 'refresh');
  r.steamPath = el('div', 'set-status');
  r.steamMsg = el('div', 'set-msg');
  r.steamPick = setButton('Choose folder…', 'secondary', async () => {
    const res = await lp.shell.pickSteamFolder();
    if (res.canceled) return;
    showMsg(r.steamMsg, res.ok ? '' : res.error, !res.ok);
    if (res.ok) { await refreshSettings(); await load(); toast('Steam folder updated'); }
  }, 'folder');
  r.steamAuto = setButton('Find automatically', 'secondary', async () => {
    await lp.shell.clearSteamFolder();
    showMsg(r.steamMsg, '');
    await refreshSettings();
    await load();
    toast('Steam folder will be found automatically');
  });
  const steamRow = setRow('Steam folder', 'Only needed if Steam is installed in a custom location.', r.steamPick, r.steamAuto);
  steamRow.querySelector('.set-text').append(r.steamPath, r.steamMsg);
  r.clearFavs = setButton('Clear favorites', 'secondary danger', async () => {
    const ok = await confirmDialog({
      title: 'Clear favorites?',
      message: `This removes ${state.favorites.size === 1 ? 'the 1 game' : `all ${state.favorites.size} games`} from Favorites. The games themselves aren’t affected.`,
      confirmLabel: 'Clear favorites',
      danger: true,
    });
    if (!ok) return;
    await lp.shell.clearFavorites();
    state.favorites = new Set();
    toast('Favorites cleared');
    render();
    r.clearFavs.disabled = true;
  });

  r.repo = el('input', 'set-input');
  r.repo.spellcheck = false;
  r.repo.placeholder = 'owner/repo';
  r.repoMsg = el('div', 'set-msg');
  const saveRepo = async (value) => {
    r.repoSave.disabled = r.repoReset.disabled = true;
    showMsg(r.repoMsg, value ? 'Checking GitHub…' : '');
    const res = await lp.shell.setModRepo(value);
    r.repoSave.disabled = r.repoReset.disabled = false;
    if (!res.ok) return showMsg(r.repoMsg, res.error, true);
    showMsg(r.repoMsg, `Mods now come from ${res.repo}.`);
    r.repo.value = res.repo;
    state.modsRepo = res.repo;
    state.mods = null;
    loadMods(true);
  };
  r.repoSave = setButton('Save', 'primary', () => saveRepo(r.repo.value.trim()));
  r.repoReset = setButton('Reset to default', 'secondary', () => saveRepo(''));
  r.repo.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveRepo(r.repo.value.trim()); });
  const repoRow = el('div', 'set-row stacked');
  const repoText = el('div', 'set-text');
  r.repo.setAttribute('aria-label', 'Mod source repository');
  repoText.append(el('div', 'set-title', 'Mod source'), el('div', 'set-help', 'The public GitHub repository mods and catalog games come from.'));
  const repoCtl = el('div', 'set-inline');
  repoCtl.append(r.repo, r.repoSave, r.repoReset);
  repoRow.append(repoText, repoCtl, r.repoMsg);

  // An optional token raises GitHub's limit from 60 to 5,000 requests an hour.
  r.token = el('input', 'set-input');
  r.token.type = 'password';
  r.token.autocomplete = 'off';
  r.token.spellcheck = false;
  r.token.placeholder = 'Paste a token (github_pat_… or ghp_…)';
  r.token.setAttribute('aria-label', 'GitHub token');
  r.tokenStatus = el('div', 'set-status');
  r.tokenMsg = el('div', 'set-msg');
  const saveToken = async () => {
    const value = r.token.value.trim();
    if (!value) return;
    r.tokenSave.disabled = true;
    showMsg(r.tokenMsg, 'Checking with GitHub…');
    const res = await lp.github.setToken(value);
    r.tokenSave.disabled = false;
    if (!res.ok) return showMsg(r.tokenMsg, res.error, true);
    r.token.value = '';
    showMsg(r.tokenMsg, 'Token saved.');
    showTokenStatus(res);
    state.mods = null;
    loadMods(true);
  };
  r.tokenSave = setButton('Save', 'primary', saveToken);
  r.tokenClear = setButton('Remove token', 'secondary danger', async () => {
    showTokenStatus(await lp.github.clearToken());
    showMsg(r.tokenMsg, 'Token removed.');
  });
  r.tokenCreate = setButton('Create a token on GitHub', 'secondary', () => lp.openUrl('https://github.com/settings/personal-access-tokens/new'), 'external-link');
  r.token.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveToken(); });
  const tokenRow = el('div', 'set-row stacked');
  const tokenText = el('div', 'set-text');
  tokenText.append(
    el('div', 'set-title', 'GitHub token'),
    el('div', 'set-help', 'Optional. Raises GitHub’s limit from 60 to 5,000 requests an hour; stored encrypted on this PC.'),
    r.tokenStatus,
  );
  const tokenCtl = el('div', 'set-inline');
  tokenCtl.append(r.token, r.tokenSave, r.tokenClear);
  const tokenLinks = el('div', 'set-inline');
  tokenLinks.append(r.tokenCreate);
  tokenRow.append(tokenText, tokenCtl, tokenLinks, r.tokenMsg);

  r.version = el('div', 'set-value');
  r.electron = el('div', 'set-value');
  r.dataPath = el('div', 'set-path');
  const dataRow = setRow('Data folder', 'Settings, favorites, collections and play history.', setButton('Open folder', 'secondary', () => lp.shell.openDataFolder(), 'folder'));
  dataRow.querySelector('.set-text').append(r.dataPath);

  view.append(
    (() => { const h = el('div', 'view-head'); const t = el('div'); t.append(el('h1', null, 'Settings')); h.append(t); return h; })(),
    (() => {
      const body = el('div', 'settings-body');
      body.append(
        setGroup('Appearance',
          setRow('Accent color', null, r.accent.wrap),
        ),
        setGroup('General',
          setRow('Start with Windows', 'Open Launchpad when you sign in.', r.login.wrap),
          setRow('Minimize when launching a game', 'Hide Launchpad while a game is running.', r.minimize.wrap),
          setRow('When closing the window', 'The tray icon reopens Launchpad or starts a recent game.', r.close.wrap),
          hotkeyRow,
        ),
        setGroup('Library',
          setRow('Rescan library', 'Detect new and removed games.', r.rescan),
          steamRow,
          setRow('Favorites', 'Remove every game from Favorites.', r.clearFavs),
        ),
        setGroup('Mods', repoRow, tokenRow),
        setGroup('About',
          setRow('Launchpad version', null, r.version),
          (() => {
            const status = el('div', 'set-status', 'Checked at startup and every few hours.');
            const btn = setButton('Check for updates', 'secondary', () => UpdaterUI.checkNow(status, btn));
            const row = setRow('Updates', 'New versions come from GitHub releases.', btn);
            row.querySelector('.set-text').append(status);
            return row;
          })(),
          setRow('Electron version', null, r.electron),
          dataRow,
          setRow('Reset Launchpad', 'Clear all Launchpad data. Installed games and mods stay.', setButton('Reset all data…', 'secondary danger', resetAll)),
        ),
      );
      return body;
    })(),
  );
  settingsUi.built = true;
}

function showTokenStatus(s) {
  const r = settingsUi.refs;
  r.tokenClear.hidden = !s.hasToken;
  let text;
  if (s.invalid) text = 'Your saved token no longer works. Paste a new one or remove it.';
  else if (!s.ok) text = s.hasToken ? 'Token saved. Couldn’t reach GitHub to check it.' : 'No token. 60 requests an hour.';
  else {
    const left = `${s.remaining.toLocaleString()} of ${s.limit.toLocaleString()} requests left this hour`;
    text = s.hasToken ? `Using a token${s.login ? ` for ${s.login}` : ''}. ${left}.` : `No token. ${left}.`;
  }
  r.tokenStatus.textContent = text;
  r.tokenStatus.classList.toggle('error', !!s.invalid);
}

function showMsg(node, text, isError = false) {
  node.textContent = text || '';
  node.classList.toggle('error', !!isError);
  node.hidden = !text;
}

async function resetAll() {
  const ok = await confirmDialog({
    title: 'Reset all Launchpad data?',
    message: 'This clears settings, favorites, play history and the games you added yourself. Your installed games and mod files are not touched.',
    confirmLabel: 'Reset everything',
    danger: true,
  });
  if (!ok) return;
  await lp.shell.resetData();
  location.reload();
}

async function refreshSettings() {
  const info = (settingsUi.info = await lp.shell.getInfo());
  const r = settingsUi.refs;
  const s = info.settings;
  r.login.input.checked = info.loginItem;
  r.minimize.input.checked = !!s.minimizeOnLaunch;
  r.close.inputs[s.closeAction === 'tray' ? 'tray' : 'quit'].checked = true;

  if (!r.hotkey.options.length) {
    r.hotkey.append(...[['', 'Off'], ...info.hotkeys.map((h) => [h, hotkeyLabel(h)])].map(([v, label]) => {
      const o = el('option', null, label);
      o.value = v;
      return o;
    }));
  }
  r.hotkey.value = s.globalHotkey || '';
  if (s.globalHotkey && !info.hotkeyActive) showMsg(r.hotkeyMsg, 'This shortcut is in use by another app.', true);

  const override = !!s.steamPath;
  r.steamPath.replaceChildren();
  if (info.steamPath) r.steamPath.append(el('span', null, override ? 'Using ' : 'Found at '), el('code', 'set-path', info.steamPath));
  else r.steamPath.textContent = 'Steam wasn’t found. Choose its folder to add your Steam games.';
  r.steamAuto.hidden = !override;
  r.clearFavs.disabled = !state.favorites.size;

  if (document.activeElement !== r.repo) r.repo.value = s.modRepo || info.defaultModRepo;
  r.repo.placeholder = info.defaultModRepo;
  r.repoReset.disabled = !s.modRepo;
  lp.github.status().then(showTokenStatus);

  r.accent.sync();
  if (Theme.hexOf('system') == null) {
    lp.theme?.get?.().then((t) => { if (t && t.systemAccent) { Theme.apply(Theme.current, t.systemAccent); r.accent.sync(); } }).catch(() => {});
  }

  r.version.textContent = info.version;
  r.electron.textContent = info.electron;
  r.dataPath.textContent = info.dataPath;
}

function renderSettings() {
  if (!settingsUi.built) buildSettings();
  return refreshSettings();
}

// A game started from the tray menu: keep "last played" in sync.
lp.shell.onLaunched((id, t) => {
  const g = state.games.find((x) => x.id === id);
  if (!g) return;
  g.lastPlayed = t;
  if (isLibraryFilter(state.filter) || state.filter === 'home') render();
});

registerView('settings', { el: $('#settingsView'), render: renderSettings });
