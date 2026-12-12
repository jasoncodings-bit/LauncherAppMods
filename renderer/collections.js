// Collections in the sidebar: nav rows, create/rename/delete dialogs, the "Add to collection" picker,
// and dropping dragged games onto a collection.
//   Collections.renderNav()           -> sync #collectionList with state.collections
//   Collections.openPicker(gameId)    -> choose which collections hold a game
//   Collections.create(prefillGameId) -> name dialog; the new collection starts with that game if given
(() => {
  const gameName = (id) => gameById(id)?.name || 'this game';
  // Collections may still list games that left the library (uninstalled, hidden): count only visible ones.
  const countVisible = (c, visible) => c.games.reduce((n, id) => n + (visible.has(id) ? 1 : 0), 0);
  const visibleIds = () => new Set(visibleGames().map((g) => g.id));

  function apply(res) {
    if (res && Array.isArray(res.collections)) state.collections = res.collections;
    render();
  }

  // ---------- nav ----------
  const rows = new Map(); // collection id -> nav button
  let emptyRow = null;

  function makeRow(c) {
    const b = el('button', 'nav-item col-nav');
    b.type = 'button';
    b.dataset.filter = `collection:${c.id}`;
    b.dataset.collection = c.id;
    const ico = el('span', 'nav-ico');
    ico.append(icon('collection', 18));
    b.append(ico, el('span', 'nav-label'), el('b'));
    return b;
  }

  function makeEmptyRow() {
    const b = el('button', 'nav-item col-nav-new');
    b.type = 'button';
    const ico = el('span', 'nav-ico');
    ico.append(icon('plus', 18));
    b.append(ico, el('span', 'nav-label', 'New collection'));
    b.addEventListener('click', () => create());
    return b;
  }

  function renderNav() {
    const host = document.getElementById('collectionList');
    if (!host) return;
    const list = [...state.collections].sort((a, b) => nameCollator.compare(a.name, b.name));
    if (!list.length) {
      rows.clear();
      emptyRow = emptyRow || makeEmptyRow();
      if (host.firstChild !== emptyRow || host.childNodes.length !== 1) host.replaceChildren(emptyRow);
      return;
    }
    if (emptyRow?.isConnected) emptyRow.remove();
    const live = new Set(list.map((c) => c.id));
    const visible = visibleIds();
    for (const [id, b] of rows) if (!live.has(id)) { b.remove(); rows.delete(id); }
    let prev = null;
    for (const c of list) {
      let b = rows.get(c.id);
      if (!b) { b = makeRow(c); rows.set(c.id, b); }
      const label = b.querySelector('.nav-label');
      if (label.textContent !== c.name) label.textContent = c.name;
      const n = countVisible(c, visible);
      const count = b.querySelector('b');
      const text = n ? String(n) : '';
      if (count.textContent !== text) count.textContent = text;
      const want = prev ? prev.nextSibling : host.firstChild;
      if (want !== b) host.insertBefore(b, want);
      prev = b;
    }
  }

  // ---------- shared dialog shell ----------
  // Builds .dialog-back > .dialog, traps Tab inside it, gives it the keyboard and controller.
  // keys(e) may return true to mark a key handled.
  function openDialog({ title, subtitle, iconName = 'collection', className = '', keys, onBack }) {
    UI.closeMenu();
    const back = el('div', 'dialog-back');
    const dlg = el('div', `dialog col-dialog ${className}`.trim());
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    const head = el('div', 'dialog-head');
    const badge = el('div', 'dialog-ico');
    badge.append(icon(iconName, 18));
    const titles = el('div', 'col-titles');
    const h = el('h2', null, title);
    h.id = `col-dlg-${Date.now()}`;
    dlg.setAttribute('aria-labelledby', h.id);
    titles.append(h);
    if (subtitle) titles.append(el('p', 'col-sub', subtitle));
    head.append(badge, titles);
    const body = el('div', 'dialog-body col-body');
    const actions = el('div', 'dialog-actions');
    dlg.append(head, body, actions);
    back.append(dlg);
    document.body.append(back);
    requestAnimationFrame(() => back.classList.add('open'));

    const prevFocus = document.activeElement;
    const focusables = () => [...dlg.querySelectorAll('input, button, [tabindex="0"]')].filter((n) => !n.disabled && n.offsetParent !== null);
    const move = (d) => {
      const list = focusables();
      if (!list.length) return;
      const i = list.indexOf(document.activeElement);
      list[(i + d + list.length) % list.length].focus();
    };
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      releaseKeys();
      releasePad();
      back.classList.remove('open');
      back.classList.add('closing');
      setTimeout(() => back.remove(), 160);
      prevFocus?.focus?.({ preventScroll: true });
    };
    const dismiss = () => (onBack ? onBack() : close());
    const releaseKeys = UI.ownKeys((e) => {
      if (keys && keys(e)) return;
      if (e.key === 'Escape') { e.preventDefault(); dismiss(); }
      else if (e.key === 'Tab') { e.preventDefault(); move(e.shiftKey ? -1 : 1); }
    });
    const releasePad = UI.padScope('collection-dialog', {
      up: () => move(-1),
      down: () => move(1),
      left: () => move(-1),
      right: () => move(1),
      confirm: () => document.activeElement?.click?.(),
      back: dismiss,
    });
    back.addEventListener('mousedown', (e) => { if (e.target === back) dismiss(); });
    return { back, dlg, body, actions, close, move };
  }

  const button = (label, cls, onClick) => UI.button({ label, cls, onClick });

  // ---------- name dialog (create / rename) ----------
  // submit(name) resolves to an API result; the dialog stays open and shows res.error on failure.
  function nameDialog({ title, subtitle, value = '', confirmLabel, submit }) {
    let busy = false;
    const d = openDialog({
      title,
      subtitle,
      keys: (e) => {
        if (e.key === 'Enter' && document.activeElement === input) { e.preventDefault(); go(); return true; }
        return false;
      },
    });
    const field = el('label', 'col-field');
    field.append(el('span', 'col-field-label', 'Name'));
    const input = el('input', 'col-input');
    input.type = 'text';
    input.maxLength = 60;
    input.value = value;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.placeholder = 'e.g. Co-op night';
    const err = el('p', 'col-error');
    err.id = `${d.dlg.getAttribute('aria-labelledby')}-err`;
    err.setAttribute('role', 'alert');
    input.setAttribute('aria-describedby', err.id);
    field.append(input);
    d.body.append(field, err);
    const ok = button(confirmLabel, 'primary', () => go());
    d.actions.append(button('Cancel', 'secondary', d.close), ok);
    input.addEventListener('input', () => { err.textContent = ''; input.removeAttribute('aria-invalid'); });
    setTimeout(() => { input.focus(); input.select(); }, 0);

    async function go() {
      if (busy) return;
      busy = true;
      ok.disabled = true;
      let res;
      try { res = await submit(input.value); } catch (e) { res = { ok: false, error: e?.message || 'Something went wrong.' }; }
      busy = false;
      ok.disabled = false;
      if (res && res.ok) { d.close(); return; }
      err.textContent = res?.error || 'Something went wrong.';
      input.setAttribute('aria-invalid', 'true');
      input.focus();
    }
  }

  function create(prefillGameId) {
    const gameId = typeof prefillGameId === 'string' ? prefillGameId : null;
    nameDialog({
      title: 'New collection',
      subtitle: gameId ? `Starts with ${gameName(gameId)}` : null,
      confirmLabel: 'Create',
      submit: async (name) => {
        const res = await lp.collections.create(name);
        if (!res?.ok) return res;
        let final = res;
        if (gameId) {
          const t = await lp.collections.toggleGame(res.collection.id, gameId);
          if (t?.ok) final = t;
        }
        state.collections = final.collections;
        navigate(`collection:${res.collection.id}`);
        toast(`Created ${res.collection.name}`);
        return res;
      },
    });
  }

  function rename(id) {
    const c = collectionById(id);
    if (!c) return;
    nameDialog({
      title: 'Rename collection',
      value: c.name,
      confirmLabel: 'Save',
      submit: async (name) => {
        const res = await lp.collections.rename(id, name);
        if (res?.ok) apply(res);
        return res;
      },
    });
  }

  async function remove(id) {
    const c = collectionById(id);
    if (!c) return;
    const yes = await confirmDialog({ title: `Delete ${c.name}?`, message: 'The games stay in your library.', confirmLabel: 'Delete', danger: true });
    if (!yes) return;
    const res = await lp.collections.remove(id);
    if (!res?.ok) return toast(res?.error || 'Couldn’t delete the collection.', true);
    apply(res);
    toast(`Deleted ${c.name}`);
  }

  // ---------- picker ----------
  function openPicker(gameId) {
    if (!gameId) return;
    const selected = new Set(state.collections.filter((c) => c.games.includes(gameId)).map((c) => c.id));
    const d = openDialog({
      title: 'Add to collection',
      subtitle: gameName(gameId),
      className: 'col-picker',
      keys: (e) => {
        const a = document.activeElement;
        if (e.key === 'Enter' && a === newInput) { e.preventDefault(); addNew(); return true; }
        if (e.key === 'Enter' && a?.classList.contains('col-check')) { e.preventDefault(); a.click(); return true; }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (a === newInput) return false;
          e.preventDefault();
          d.move(e.key === 'ArrowDown' ? 1 : -1);
          return true;
        }
        return false;
      },
    });

    const list = el('div', 'col-rows');
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', 'Collections');
    function paintRows() {
      const sorted = [...state.collections].sort((a, b) => nameCollator.compare(a.name, b.name));
      if (!sorted.length) {
        list.replaceChildren(el('p', 'col-none', 'No collections yet.'));
        return;
      }
      const visible = visibleIds();
      list.replaceChildren(...sorted.map((c) => {
        const row = el('label', 'col-row');
        row.dataset.id = c.id;
        const box = el('input', 'col-check');
        box.type = 'checkbox';
        box.checked = selected.has(c.id);
        box.addEventListener('change', () => { if (box.checked) selected.add(c.id); else selected.delete(c.id); });
        const n = countVisible(c, visible);
        row.append(box, el('span', 'col-row-name', c.name), el('span', 'col-row-count', n ? String(n) : ''));
        return row;
      }));
    }
    paintRows();

    const add = el('div', 'col-add');
    const newInput = el('input', 'col-input');
    newInput.type = 'text';
    newInput.maxLength = 60;
    newInput.placeholder = 'New collection';
    newInput.setAttribute('aria-label', 'New collection name');
    newInput.autocomplete = 'off';
    newInput.spellcheck = false;
    const addBtn = button('Add', 'secondary', () => addNew());
    add.append(newInput, addBtn);
    const err = el('p', 'col-error');
    err.setAttribute('role', 'alert');
    newInput.addEventListener('input', () => { err.textContent = ''; });
    d.body.append(list, add, err);

    let busy = false;
    async function addNew() {
      if (busy) return;
      if (!newInput.value.trim()) { newInput.focus(); return; }
      busy = true;
      addBtn.disabled = true;
      const res = await lp.collections.create(newInput.value).catch((e) => ({ ok: false, error: e?.message }));
      busy = false;
      addBtn.disabled = false;
      if (!res?.ok) { err.textContent = res?.error || 'Something went wrong.'; newInput.focus(); return; }
      selected.add(res.collection.id);
      apply(res);
      newInput.value = '';
      paintRows();
      list.querySelector(`[data-id="${res.collection.id}"]`)?.scrollIntoView({ block: 'nearest' });
      newInput.focus();
    }

    let saving = false;
    async function done() {
      if (saving) return;
      saving = true;
      const before = state.collections.filter((c) => c.games.includes(gameId)).map((c) => c.id).sort().join();
      const after = [...selected].filter((id) => collectionById(id)).sort();
      if (before === after.join()) { d.close(); return; }
      const res = await lp.collections.setMembership(gameId, after).catch((e) => ({ ok: false, error: e?.message }));
      saving = false;
      if (!res?.ok) { err.textContent = res?.error || 'Couldn’t save.'; return; }
      d.close();
      apply(res);
      toast(after.length ? `Saved to ${plural(after.length, 'collection')}` : 'Removed from all collections');
    }
    d.actions.append(button('Cancel', 'secondary', d.close), button('Done', 'primary', done));
    setTimeout(() => (list.querySelector('.col-check') || newInput).focus(), 0);
  }

  // ---------- context menu ----------
  function onContextMenu(e) {
    const b = e.target.closest('.col-nav[data-collection]');
    if (!b) return;
    e.preventDefault();
    const id = b.dataset.collection;
    UI.openMenu([
      { label: 'Rename…', icon: 'edit', onSelect: () => rename(id) },
      'sep',
      { label: 'Delete', icon: 'trash', danger: true, onSelect: () => remove(id) },
    ], { x: e.clientX, y: e.clientY });
  }

  // ---------- drag and drop ----------
  const isGameDrag = (e) => [...(e.dataTransfer?.types || [])].includes(GAME_DRAG_TYPE);
  const dropTarget = (e) => e.target.closest?.('.col-nav[data-collection], .col-nav-new, #navCollections .nav-heading');
  let lit = null;
  const light = (t) => {
    if (lit === t) return;
    lit?.classList.remove('col-drop');
    lit = t;
    lit?.classList.add('col-drop');
  };

  async function dropOn(target, gameId) {
    if (target.matches('.col-nav[data-collection]')) {
      const c = collectionById(target.dataset.collection);
      if (!c) return;
      if (c.games.includes(gameId)) return toast(`Already in ${c.name}`);
      const res = await lp.collections.toggleGame(c.id, gameId);
      if (!res?.ok) return toast(res?.error || 'Couldn’t add the game.', true);
      apply(res);
      toast(`Added to ${c.name}`);
    } else {
      create(gameId);
    }
  }

  function wireDrops(host) {
    host.addEventListener('dragover', (e) => {
      if (!isGameDrag(e)) return;
      const t = dropTarget(e);
      light(t);
      if (!t) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    host.addEventListener('dragleave', (e) => { if (!host.contains(e.relatedTarget)) light(null); });
    host.addEventListener('drop', (e) => {
      const t = dropTarget(e);
      light(null);
      if (!t || !isGameDrag(e)) return;
      e.preventDefault();
      const gameId = e.dataTransfer.getData(GAME_DRAG_TYPE);
      if (gameId) dropOn(t, gameId);
    });
    document.addEventListener('dragend', () => light(null));
  }

  // ---------- startup ----------
  const group = document.getElementById('navCollections');
  if (group) {
    group.addEventListener('contextmenu', onContextMenu);
    wireDrops(group);
  }
  document.getElementById('newCollection')?.addEventListener('click', (e) => { e.stopPropagation(); create(); });

  // palette.js loads later and registers these on startup.
  const paletteCommands = [
    { id: 'collection:new', title: 'New collection', icon: 'collection', keywords: ['create', 'group', 'list'], run: () => create() },
  ];

  window.Collections = { renderNav, openPicker, create, paletteCommands };
})();
