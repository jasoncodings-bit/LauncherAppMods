// Command palette (Ctrl+K) and keyboard shortcuts sheet (?).
//   Palette.open(query), Palette.close(), Palette.isOpen()
//   Palette.register({ id, title, group, icon, hint, keywords, when?, run })  adds a command
//   Modules loaded earlier expose their commands as window.X.paletteCommands (see startup below).
//   Palette.shortcuts()  opens the shortcuts sheet
(() => {
  const ic = (name, size = 16) => {
    const s = el('span', 'cmdk-ico');
    s.append(icon(name, size));
    return s;
  };
  const GROUP_ORDER = ['Games', 'Go to', 'Commands'];
  const LIMITS = { Games: 8, 'Go to': 6, Commands: 12 };

  // ---------- fuzzy matching ----------
  // Returns { score, idx } or null. Prefix beats word-start beats loose subsequence.
  function fuzzy(text, q) {
    if (!q) return { score: 0, idx: [] };
    const t = text.toLowerCase();
    const at = t.indexOf(q);
    if (at === 0) return { score: 1000 - t.length, idx: range(0, q.length) };
    if (at > 0 && /[\s\-_:.(]/.test(t[at - 1])) return { score: 800 - at - t.length / 10, idx: range(at, q.length) };
    // word-start acronym match, e.g. "rl" -> "Rocket League"
    const starts = [];
    for (let i = 0; i < t.length; i++) if (i === 0 || /[\s\-_:.(]/.test(t[i - 1])) starts.push(i);
    let wi = 0;
    const acro = [];
    for (const ch of q) {
      while (wi < starts.length && t[starts[wi]] !== ch) wi++;
      if (wi >= starts.length) break;
      acro.push(starts[wi++]);
    }
    if (acro.length === q.length) return { score: 600 - t.length / 10, idx: acro };
    if (at > 0) return { score: 500 - at - t.length / 10, idx: range(at, q.length) };
    // subsequence, rewarding consecutive runs
    const idx = [];
    let score = 200, last = -2;
    for (let i = 0, j = 0; i < t.length && j < q.length; i++) {
      if (t[i] === q[j]) {
        score += i === last + 1 ? 6 : (starts.includes(i) ? 4 : 0);
        score -= Math.min(i - last - 1, 6) * 0.5;
        idx.push(i); last = i; j++;
      }
    }
    if (idx.length < q.length) return null;
    return { score: score - t.length / 10, idx };
  }
  const range = (a, n) => Array.from({ length: n }, (_, i) => a + i);

  function bestMatch(item, q) {
    const m = fuzzy(item.title, q);
    if (m) return m;
    let best = null;
    for (const k of item.keywords || []) {
      const km = fuzzy(String(k), q);
      if (km && (!best || km.score > best.score)) best = km;
    }
    return best ? { score: best.score - 100, idx: [] } : null;
  }

  // ---------- items ----------
  const registered = new Map();
  const register = (cmd) => { if (cmd && cmd.id && typeof cmd.run === 'function') registered.set(cmd.id, { group: 'Commands', ...cmd }); };

  function gameItems() {
    return visibleGames().map((g) => ({
      id: `game:${g.id}`, kind: 'game', game: g, group: 'Games', title: g.name || 'Untitled',
      keywords: [SOURCE_LABEL[g.source] || g.source || ''],
      hint: state.running.has(g.id) ? 'Running' : (g.lastPlayed ? cap(timeAgo(g.lastPlayed)) : (SOURCE_LABEL[g.source] || '')),
      run: () => launch(g.id),
      alt: () => window.gamePage.open(g.id),
    }));
  }

  function navItems() {
    return [...document.querySelectorAll('#sidebar .nav-item[data-filter]')]
      .filter((b) => b.offsetParent !== null || b.getClientRects().length)
      .map((b) => {
        const label = (b.querySelector('.nav-label')?.textContent || b.textContent || '').trim();
        const iconName = b.querySelector('[data-icon]')?.dataset.icon || 'arrow-right';
        return {
          id: `nav:${b.dataset.filter}`, group: 'Go to', title: label, icon: iconName,
          hint: state.filter === b.dataset.filter ? 'Current' : '', keywords: [b.dataset.filter, 'go to', 'open'],
          run: () => { if (window.gamePage.isOpen()) window.gamePage.close(); navigate(b.dataset.filter); },
        };
      })
      .filter((i) => i.title);
  }

  function builtinCommands() {
    const sel = state.selectedId && gameById(state.selectedId);
    const cmds = [
      { id: 'add-game', title: 'Add game', icon: 'plus', keywords: ['new', 'import', 'exe'], common: true, run: () => openModal(null) },
      { id: 'rescan', title: 'Rescan library', icon: 'refresh', keywords: ['refresh', 'scan', 'steam'], common: true, run: () => rescan() },
      { id: 'couch', title: 'Couch mode', icon: 'tv', hint: 'F11', hintKey: true, keywords: ['fullscreen', 'controller', 'big picture'], common: true, run: () => window.couch.open() },
      { id: 'surprise', title: 'Pick a random game', icon: 'shuffle', keywords: ['random', 'pick', 'surprise'], common: true, run: surprise },
      {
        id: 'favorite', title: sel && state.favorites.has(sel.id) ? `Remove ${sel.name} from favorites` : `Add ${sel ? sel.name : 'selected game'} to favorites`,
        icon: 'star', keywords: ['favorite', 'favourite', 'star', 'toggle'], when: () => !!sel, run: () => toggleFavorite(sel.id),
      },
      { id: 'layout-grid', title: 'Switch to grid layout', icon: 'grid', keywords: ['view', 'layout', 'covers'], when: () => state.layout !== 'grid', run: () => setLayout('grid') },
      { id: 'layout-list', title: 'Switch to list layout', icon: 'list', keywords: ['view', 'layout', 'table'], when: () => state.layout !== 'list', run: () => setLayout('list') },
      { id: 'reload-mods', title: 'Reload mods', icon: 'puzzle', keywords: ['mods', 'refresh', 'bepinex', 'plugins'], run: () => loadMods(true) },
      { id: 'data-folder', title: 'Open data folder', icon: 'folder', keywords: ['files', 'settings', 'explorer'], run: () => lp.shell.openDataFolder() },
      { id: 'shortcuts', title: 'Keyboard shortcuts', icon: 'keyboard', hint: '?', hintKey: true, keywords: ['help', 'keys', 'hotkeys'], common: true, run: () => setTimeout(openShortcuts, 0) },
    ];
    const accents = Theme.ACCENTS;
    for (const [id, a] of Object.entries(accents)) {
      cmds.push({
        id: `accent:${id}`, title: `Accent: ${a.name}`, icon: 'palette', keywords: ['theme', 'color', 'colour', 'accent'],
        hint: Theme.current === id ? 'Current' : '', swatch: a.hex,
        run: () => setAccent(id),
      });
    }
    return cmds.map((c) => ({ group: 'Commands', ...c }));
  }

  function setLayout(mode) {
    if (window.gamePage.isOpen()) window.gamePage.close();
    applyLayout(mode);
    lp.setSetting('libraryView', mode);
    if (isLibraryFilter(state.filter)) render(); else navigate('all');
  }

  async function setAccent(id) {
    let sys;
    if (id === 'system') { try { sys = (await lp.theme.get()).systemAccent; } catch { /* keep default */ } }
    Theme.apply(id, sys);
    state.settings.accent = id;
    lp.setSetting('accent', id);
  }

  function surprise() {
    const list = visibleGames();
    if (!list.length) return toast('No games to pick from');
    const g = list[Math.floor(Math.random() * list.length)];
    window.gamePage.open(g.id);
  }

  function allCommands() {
    return [...builtinCommands(), ...[...registered.values()].map((c) => ({ group: 'Commands', ...c }))]
      .filter((c) => { try { return !c.when || c.when(); } catch { return false; } });
  }

  function search(query) {
    const q = query.trim().toLowerCase();
    const groups = new Map(GROUP_ORDER.map((g) => [g, []]));
    const push = (item) => {
      if (!groups.has(item.group)) groups.set(item.group, []);
      groups.get(item.group).push(item);
    };
    if (!q) {
      const recent = visibleGames().filter((g) => g.lastPlayed).sort((a, b) => b.lastPlayed - a.lastPlayed).slice(0, 5);
      const ids = new Set(recent.map((g) => `game:${g.id}`));
      gameItems().filter((i) => ids.has(i.id)).sort((a, b) => b.game.lastPlayed - a.game.lastPlayed).forEach((i) => push({ ...i, idx: [] }));
      allCommands().filter((c) => c.common).forEach((c) => push({ ...c, idx: [] }));
    } else {
      const scored = [];
      for (const item of [...gameItems(), ...navItems(), ...allCommands()]) {
        const m = bestMatch(item, q);
        if (m) scored.push({ ...item, idx: m.idx, score: m.score });
      }
      scored.sort((a, b) => b.score - a.score);
      const counts = {};
      for (const s of scored) {
        counts[s.group] = (counts[s.group] || 0) + 1;
        if (counts[s.group] <= (LIMITS[s.group] || 8)) push(s);
      }
    }
    const out = [];
    for (const [name, items] of groups) if (items.length) out.push({ name, items });
    // the group holding the single best hit leads when searching
    if (q && out.length > 1) out.sort((a, b) => b.items[0].score - a.items[0].score);
    return out;
  }

  // ---------- palette DOM ----------
  let back = null, input = null, listEl = null, flat = [], sel = 0;
  let releaseKeys = null, releasePad = null, prevFocus = null, closing = null;

  function build() {
    back = el('div', 'cmdk-back');
    const box = el('div', 'cmdk');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Command palette');
    const row = el('div', 'cmdk-input-row');
    row.append(ic('search', 18));
    input = el('input', 'cmdk-input');
    input.type = 'text';
    input.placeholder = 'Search games, pages and commands';
    input.spellcheck = false;
    input.setAttribute('aria-controls', 'cmdkList');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'true');
    const esc = el('span', 'kbd cmdk-esc', 'Esc');
    row.append(input, esc);
    listEl = el('div', 'cmdk-list');
    listEl.id = 'cmdkList';
    listEl.setAttribute('role', 'listbox');
    const foot = el('div', 'cmdk-foot');
    const hint = (keys, label) => {
      const h = el('span', 'cmdk-foot-item');
      keys.forEach((k) => h.append(el('span', 'kbd', k)));
      h.append(el('span', null, label));
      return h;
    };
    foot.append(hint(['↑', '↓'], 'Navigate'), hint(['Enter'], 'Play / run'), hint(['Shift', 'Enter'], 'Details'), hint(['Esc'], 'Close'));
    box.append(row, listEl, foot);
    back.append(box);
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
    input.addEventListener('input', () => { sel = 0; renderList(); });
    listEl.addEventListener('mousemove', (e) => {
      const r = e.target.closest('.cmdk-item');
      if (r && +r.dataset.i !== sel) setSel(+r.dataset.i, false);
    });
    listEl.addEventListener('click', (e) => {
      const r = e.target.closest('.cmdk-item');
      if (r) runAt(+r.dataset.i, e.shiftKey);
    });
  }

  function highlight(text, idx) {
    const frag = document.createDocumentFragment();
    if (!idx?.length) { frag.append(text); return frag; }
    const set = new Set(idx);
    let buf = '', on = false;
    const flush = () => {
      if (!buf) return;
      if (on) frag.append(el('mark', 'cmdk-hl', buf)); else frag.append(buf);
      buf = '';
    };
    for (let i = 0; i < text.length; i++) {
      const m = set.has(i);
      if (m !== on) { flush(); on = m; }
      buf += text[i];
    }
    flush();
    return frag;
  }

  function leading(item) {
    if (item.kind === 'game') {
      const t = el('span', 'cmdk-thumb');
      const g = item.game;
      const fb = () => {
        t.textContent = (g.name || '?').trim().charAt(0).toUpperCase();
        t.style.background = `hsl(${hue(g.name || g.id)} 35% 30%)`;
        t.classList.add('cmdk-thumb-fb');
      };
      const urls = coverUrls(g);
      if (urls.length) t.append(artImg(urls, fb, { eager: true })); else fb();
      return t;
    }
    if (item.swatch !== undefined) {
      const w = el('span', 'cmdk-swatch-wrap');
      const s = el('span', 'cmdk-swatch');
      s.style.background = item.swatch || 'conic-gradient(#4f8cff, #22c58b, #ff7a2f, #ff5c7a, #4f8cff)';
      w.append(s);
      return w;
    }
    return ic(item.icon || 'command', 16);
  }

  function renderList() {
    const groups = search(input.value);
    flat = [];
    listEl.replaceChildren();
    if (!groups.length) {
      const empty = el('div', 'cmdk-empty');
      empty.append(el('div', 'cmdk-empty-title', 'No results'), el('div', 'cmdk-empty-text', `Nothing matches "${input.value.trim()}"`));
      listEl.append(empty);
      return;
    }
    const q = input.value.trim();
    for (const g of groups) {
      const sec = el('div', 'cmdk-group');
      sec.setAttribute('role', 'group');
      sec.append(el('div', 'cmdk-group-title', !q && g.name === 'Games' ? 'Recently played' : g.name));
      for (const item of g.items) {
        const i = flat.length;
        flat.push(item);
        const r = el('div', 'cmdk-item');
        r.id = `cmdk-opt-${i}`;
        r.dataset.i = i;
        r.setAttribute('role', 'option');
        const title = el('span', 'cmdk-title');
        title.append(highlight(item.title, item.idx));
        r.append(leading(item), title);
        const hint = item.kind === 'game' ? item.hint : (item.hint || '');
        if (hint) r.append(el('span', item.hintKey ? 'kbd cmdk-hint-key' : 'cmdk-hint', hint));
        if (item.kind === 'game') {
          const act = el('span', 'cmdk-act', state.running.has(item.game.id) ? 'Running' : 'Play');
          r.append(act);
        }
        sec.append(r);
      }
      listEl.append(sec);
    }
    setSel(Math.min(sel, flat.length - 1), true);
  }

  function setSel(i, scroll) {
    if (!flat.length) return;
    sel = Math.max(0, Math.min(flat.length - 1, i));
    listEl.querySelectorAll('.cmdk-item.on').forEach((r) => { r.classList.remove('on'); r.setAttribute('aria-selected', 'false'); });
    const r = listEl.querySelector(`[data-i="${sel}"]`);
    if (!r) return;
    r.classList.add('on');
    r.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', r.id);
    if (scroll) {
      if (sel === 0) listEl.scrollTop = 0;
      else r.scrollIntoView({ block: 'nearest' });
    }
  }

  function runAt(i, alt) {
    const item = flat[i];
    if (!item) return;
    close(false);
    try {
      if (alt && item.alt) item.alt();
      else item.run();
    } catch (err) { console.error(err); toast('Something went wrong', true); }
  }

  const pageSize = () => Math.max(1, Math.floor(listEl.clientHeight / 40) - 1);

  function onKey(e) {
    const k = e.key;
    if (k === 'Escape') { e.preventDefault(); close(); return; }
    if (k === 'ArrowDown' || (k === 'Tab' && !e.shiftKey) || (e.ctrlKey && k === 'n')) { e.preventDefault(); setSel(sel + 1 >= flat.length ? 0 : sel + 1, true); return; }
    if (k === 'ArrowUp' || (k === 'Tab' && e.shiftKey) || (e.ctrlKey && k === 'p')) { e.preventDefault(); setSel(sel - 1 < 0 ? flat.length - 1 : sel - 1, true); return; }
    if (k === 'PageDown') { e.preventDefault(); setSel(sel + pageSize(), true); return; }
    if (k === 'PageUp') { e.preventDefault(); setSel(sel - pageSize(), true); return; }
    if ((k === 'Home' || k === 'End') && (e.ctrlKey || !input.value)) { e.preventDefault(); setSel(k === 'Home' ? 0 : flat.length - 1, true); return; }
    if (k === 'Enter') { e.preventDefault(); runAt(sel, e.shiftKey); return; }
    if (e.ctrlKey && k.toLowerCase() === 'k') { e.preventDefault(); close(); return; }
    if (document.activeElement !== input && k.length === 1 && !e.ctrlKey && !e.altKey) input.focus();
  }

  function open(query = '') {
    if (window.couch.isOpen) return;
    if (isOpen()) { input.value = query; sel = 0; renderList(); input.focus(); input.select(); return; }
    if (closing) { clearTimeout(closing); closing = null; back?.remove(); }
    if (!back) build();
    prevFocus = document.activeElement;
    input.value = query;
    sel = 0;
    back.classList.remove('closing', 'open');
    document.body.append(back);
    renderList();
    requestAnimationFrame(() => back.classList.add('open'));
    input.focus();
    releaseKeys = UI.ownKeys(onKey);
    releasePad = UI.padScope('palette', {
      up: () => setSel(sel - 1, true),
      down: () => setSel(sel + 1, true),
      confirm: () => runAt(sel, false),
      back: () => close(),
    });
    document.getElementById('cmdTrigger')?.setAttribute('aria-expanded', 'true');
  }

  function close(restoreFocus = true) {
    if (!isOpen()) return;
    releaseKeys?.(); releaseKeys = null;
    releasePad?.(); releasePad = null;
    back.classList.remove('open');
    back.classList.add('closing');
    const node = back;
    closing = setTimeout(() => { node.remove(); closing = null; }, 140);
    document.getElementById('cmdTrigger')?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && prevFocus && document.contains(prevFocus) && prevFocus !== document.body) prevFocus.focus?.({ preventScroll: true });
    else input.blur();
    prevFocus = null;
  }

  const isOpen = () => !!back && back.isConnected && !back.classList.contains('closing');

  // ---------- shortcuts sheet ----------
  const SHORTCUTS = [
    ['Anywhere', [
      [['Ctrl', 'K'], 'Search games and commands'],
      [['?'], 'Keyboard shortcuts'],
      [['F11'], 'Couch mode'],
    ]],
    ['Library', [
      [['←', '→', '↑', '↓'], 'Move selection'],
      [['Enter'], 'Play selected game'],
      [['Space'], 'Open details'],
      [['/'], 'Search library'],
      [['Right-click'], 'Game options'],
    ]],
    ['Details page', [
      [['Esc'], 'Back to library'],
      [['Enter'], 'Play'],
    ]],
  ];
  let sheet = null, sheetKeys = null, sheetPad = null, sheetPrevFocus = null;

  function openShortcuts() {
    if (sheet || window.couch.isOpen) return;
    if (isOpen()) close();
    sheetPrevFocus = document.activeElement;
    sheet = el('div', 'cmdk-back cmdk-sheet-back');
    const dlg = el('div', 'cmdk-sheet');
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-labelledby', 'cmdkSheetTitle');
    const head = el('div', 'cmdk-sheet-head');
    const h = el('h2', null, 'Keyboard shortcuts');
    h.id = 'cmdkSheetTitle';
    const x = el('button', 'btn ghost icon small cmdk-sheet-close');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.append(icon('x', 16));
    x.addEventListener('click', closeShortcuts);
    head.append(h, x);
    const body = el('div', 'cmdk-sheet-body');
    for (const [group, rows] of SHORTCUTS) {
      const sec = el('section', 'cmdk-sheet-group');
      sec.append(el('h3', 'cmdk-sheet-title', group));
      const dl = el('dl', 'cmdk-sheet-list');
      for (const [keys, label] of rows) {
        const row = el('div', 'cmdk-sheet-row');
        const dd = el('dd', 'cmdk-sheet-keys');
        keys.forEach((k) => dd.append(el('span', 'kbd', k)));
        row.append(el('dt', null, label), dd);
        dl.append(row);
      }
      sec.append(dl);
      body.append(sec);
    }
    dlg.append(head, body);
    sheet.append(dlg);
    sheet.addEventListener('mousedown', (e) => { if (e.target === sheet) closeShortcuts(); });
    document.body.append(sheet);
    requestAnimationFrame(() => sheet?.classList.add('open'));
    dlg.tabIndex = -1;
    dlg.focus({ preventScroll: true });
    sheetKeys = UI.ownKeys((e) => {
      if (e.key === 'Escape' || e.key === '?' || (e.key === 'Enter' && document.activeElement !== x)) { e.preventDefault(); closeShortcuts(); }
      else if (e.ctrlKey && e.key.toLowerCase() === 'k') { e.preventDefault(); closeShortcuts(); open(); }
      else if (e.key === 'Enter') { e.preventDefault(); closeShortcuts(); }
    });
    sheetPad = UI.padScope('shortcuts', { back: closeShortcuts, confirm: closeShortcuts });
  }

  function closeShortcuts() {
    if (!sheet) return;
    sheetKeys?.(); sheetKeys = null;
    sheetPad?.(); sheetPad = null;
    const node = sheet;
    sheet = null;
    node.classList.remove('open');
    node.classList.add('closing');
    setTimeout(() => node.remove(), 140);
    if (sheetPrevFocus && document.contains(sheetPrevFocus)) sheetPrevFocus.focus?.({ preventScroll: true });
    sheetPrevFocus = null;
  }

  // ---------- global triggers ----------
  // ui.js's capture listener runs first and stops propagation while any overlay owns the keyboard,
  // so reaching this handler means nothing else has claimed keys.
  const typing = (a) => !!a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable);
  const overlayOpen = () => !!document.querySelector('.dialog-back.open, #modalBack.open, .menu-pop, .ctx-menu');
  window.addEventListener('keydown', (e) => {
    if (window.couch.isOpen || isOpen() || sheet) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      e.stopImmediatePropagation();
      open();
      return;
    }
    if (e.key === '?' && !e.ctrlKey && !e.altKey && !e.metaKey && !typing(document.activeElement) && !overlayOpen()) {
      e.preventDefault();
      e.stopImmediatePropagation();
      openShortcuts();
    }
  }, true);

  document.getElementById('cmdTrigger')?.addEventListener('click', () => (isOpen() ? close() : open()));

  for (const cmd of window.Collections.paletteCommands) register(cmd);

  window.Palette = { open, close, isOpen, register, shortcuts: openShortcuts };
})();
