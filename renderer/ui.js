// Launchpad UI components (no framework).
//   UI.dropdown(selectEl)          -> custom dropdown that drives a hidden native <select>
//   UI.openMenu(items, position)   -> popover / context menu
//   UI.menuItem(item)              -> one styled menu row (also used for the hero "more" menu)
//   UI.emptyState(el, opts)        -> icon + title + text + optional action
//   confirmDialog({ title, message, confirmLabel, cancelLabel, danger }) -> Promise<boolean>
//   UI.ownKeys(fn) / UI.padScope(name, actions) -> give one surface the keyboard / controller
//   Tooltips: any element with data-tip="…" gets a styled tooltip (data-tip-pos="bottom" to flip).
(() => {
  const mk = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const ic = (name, size) => window.icon(name, size);

  // Swallow keys while an overlay owns the keyboard, so the library's global
  // shortcuts (arrows, type-to-search, Enter to launch) don't fire behind it.
  const keyOwners = [];
  window.addEventListener('keydown', (e) => {
    const owner = keyOwners[keyOwners.length - 1];
    if (!owner) return;
    e.stopImmediatePropagation();
    owner(e);
  }, true);
  const ownKeys = (fn) => { keyOwners.push(fn); return () => { const i = keyOwners.indexOf(fn); if (i >= 0) keyOwners.splice(i, 1); }; };

  // Controller input: push a gamepad context so only this surface gets actions until released.
  //   padScope('menu', { up: fn, down: fn, confirm: fn, back: fn }) -> release()
  let scopeSeq = 0;
  function padScope(name, map) {
    const gp = window.gamepad;
    const ctx = `${name}#${++scopeSeq}`;
    if (!gp) return Object.assign(() => {}, { context: ctx, owns: () => true });
    gp.pushContext(ctx);
    const offs = Object.entries(map).map(([action, fn]) => gp.on(action, fn, ctx));
    let done = false;
    const release = () => { if (done) return; done = true; offs.forEach((off) => off()); gp.popContext(ctx); };
    release.context = ctx;
    release.owns = () => !done && gp.context === ctx; // is this surface on top right now?
    return release;
  }

  function placeNear(pop, pos) {
    pop.style.left = '0px'; pop.style.top = '0px';
    const r = pop.getBoundingClientRect();
    const vw = innerWidth, vh = innerHeight, m = 8;
    let x, y;
    if (pos.anchor) {
      const a = pos.anchor.getBoundingClientRect();
      x = pos.align === 'end' ? a.right - r.width : a.left;
      y = a.bottom + 6;
      if (y + r.height > vh - m) y = a.top - r.height - 6;
      if (pos.matchWidth) pop.style.minWidth = `${a.width}px`;
    } else {
      x = pos.x; y = pos.y;
      if (x + r.width > vw - m) x = Math.max(m, x - r.width);
      if (y + r.height > vh - m) y = Math.max(m, y - r.height);
    }
    pop.style.left = `${Math.max(m, Math.min(x, vw - r.width - m))}px`;
    pop.style.top = `${Math.max(m, y)}px`;
  }

  // ---------- menu ----------
  function menuItem(item) {
    if (item === 'sep' || item.sep) return mk('div', 'menu-sep');
    const b = mk('button', `menu-item${item.danger ? ' danger' : ''}`);
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.disabled = !!item.disabled;
    const lead = mk('span', 'menu-ico');
    if (item.icon) lead.append(ic(item.icon, 16));
    b.append(lead, mk('span', 'menu-label', item.label));
    if (item.hint) b.append(mk('span', 'menu-hint', item.hint));
    if (item.checked) { const c = mk('span', 'menu-check'); c.append(ic('check', 14)); b.append(c); }
    return b;
  }

  let openClose = null;
  function closeMenu() { if (openClose) openClose(); }

  function openMenu(items, pos, opts = {}) {
    closeMenu();
    const menu = mk('div', `menu popover ${opts.className || ''}`);
    menu.setAttribute('role', 'menu');
    const buttons = [];
    for (const it of items) {
      if (!it) continue;
      const row = menuItem(it);
      if (row.tagName === 'BUTTON') {
        buttons.push(row);
        row.addEventListener('click', () => { close(); it.onSelect && it.onSelect(); });
        row.addEventListener('mousemove', () => row.focus({ preventScroll: true }));
      }
      menu.append(row);
    }
    document.body.append(menu);
    placeNear(menu, pos);
    requestAnimationFrame(() => menu.classList.add('open'));

    const prevFocus = document.activeElement;
    const enabled = () => buttons.filter((b) => !b.disabled);
    const focusAt = (i) => { const list = enabled(); if (list.length) list[(i + list.length) % list.length].focus({ preventScroll: true }); };
    if (opts.focusFirst !== false && pos.anchor) focusAt(0);
    else menu.tabIndex = -1, menu.focus({ preventScroll: true });

    const release = ownKeys((e) => {
      const list = enabled();
      const i = list.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); close(); prevFocus?.focus?.({ preventScroll: true }); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); focusAt(i + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); focusAt(i < 0 ? -1 : i - 1); }
      else if (e.key === 'Home') { e.preventDefault(); focusAt(0); }
      else if (e.key === 'End') { e.preventDefault(); focusAt(-1); }
      else if (e.key === 'Tab') { e.preventDefault(); close(); }
    });
    const releasePad = padScope('menu', {
      up: () => { const i = enabled().indexOf(document.activeElement); focusAt(i < 0 ? -1 : i - 1); },
      down: () => focusAt(enabled().indexOf(document.activeElement) + 1),
      confirm: () => { if (buttons.includes(document.activeElement)) document.activeElement.click(); },
      back: () => { close(); prevFocus?.focus?.({ preventScroll: true }); },
    });
    const outside = (e) => { if (!menu.contains(e.target) && !(pos.anchor && pos.anchor.contains(e.target))) close(); };
    setTimeout(() => {
      document.addEventListener('mousedown', outside, true);
      window.addEventListener('blur', close);
      window.addEventListener('resize', close);
      document.addEventListener('wheel', close, { passive: true, capture: true });
    });
    function close() {
      if (!menu.isConnected) return;
      release();
      releasePad();
      document.removeEventListener('mousedown', outside, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
      document.removeEventListener('wheel', close, { capture: true });
      menu.remove();
      openClose = null;
      opts.onClose && opts.onClose();
    }
    openClose = close;
    return { el: menu, close };
  }

  // ---------- dropdown (replaces a native <select>, keeps its value/change semantics) ----------
  function dropdown(select) {
    if (select._dropdown) return select._dropdown;
    const wrap = mk('div', 'dropdown');
    const btn = mk('button', 'dropdown-btn');
    btn.type = 'button';
    btn.setAttribute('aria-haspopup', 'listbox');
    const label = mk('span', 'dropdown-label');
    const chev = mk('span', 'dropdown-chev');
    chev.append(ic('chevron-down', 14));
    if (select.dataset.leadIcon) { const lead = mk('span', 'dropdown-lead'); lead.append(ic(select.dataset.leadIcon, 15)); btn.append(lead); }
    btn.append(label, chev);
    if (select.title) btn.dataset.tip = select.title;
    btn.setAttribute('aria-label', select.getAttribute('aria-label') || select.title || '');
    select.before(wrap);
    wrap.append(btn, select);
    select.classList.add('native-hidden');
    select.tabIndex = -1;

    const sync = () => {
      const o = select.options[select.selectedIndex];
      label.textContent = o ? o.textContent : '';
      btn.disabled = select.disabled;
    };
    // keep the label right when code sets select.value directly
    const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    Object.defineProperty(select, 'value', {
      configurable: true,
      get() { return desc.get.call(this); },
      set(v) { desc.set.call(this, v); sync(); },
    });
    new MutationObserver(sync).observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });

    let menu = null;
    const open = () => {
      if (menu) return menu.close();
      const items = [...select.options].map((o) => ({
        label: o.textContent,
        checked: o.value === select.value,
        onSelect: () => {
          if (select.value === o.value) return;
          select.value = o.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        },
      }));
      wrap.classList.add('open');
      menu = openMenu(items, { anchor: btn, matchWidth: true }, {
        className: 'dropdown-menu',
        onClose: () => { wrap.classList.remove('open'); menu = null; },
      });
      const cur = [...menu.el.querySelectorAll('.menu-item')][select.selectedIndex];
      cur && cur.focus({ preventScroll: true });
    };
    btn.addEventListener('click', open);
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); open(); }
    });
    sync();
    return (select._dropdown = { el: wrap, button: btn, sync, open });
  }

  // ---------- tooltips ----------
  const tip = mk('div', 'tooltip');
  tip.setAttribute('role', 'tooltip');
  let tipTimer, tipFor = null;
  function showTip(t) {
    const text = t.dataset.tip;
    if (!text || t.disabled) return;
    tip.textContent = text;
    document.body.append(tip);
    const a = t.getBoundingClientRect(), r = tip.getBoundingClientRect();
    const below = t.dataset.tipPos === 'bottom' || a.top - r.height - 8 < 4;
    const x = Math.max(6, Math.min(a.left + a.width / 2 - r.width / 2, innerWidth - r.width - 6));
    tip.style.left = `${x}px`;
    tip.style.top = `${below ? a.bottom + 8 : a.top - r.height - 8}px`;
    tip.classList.add('show');
  }
  function hideTip() { clearTimeout(tipTimer); tipFor = null; tip.classList.remove('show'); }
  document.addEventListener('mouseover', (e) => {
    const t = e.target.closest?.('[data-tip]');
    if (t === tipFor) return;
    hideTip();
    if (!t) return;
    tipFor = t;
    tipTimer = setTimeout(() => showTip(t), 450);
  });
  document.addEventListener('focusin', (e) => {
    const t = e.target.closest?.('[data-tip]');
    hideTip();
    if (t && t.matches(':focus-visible')) { tipFor = t; tipTimer = setTimeout(() => showTip(t), 250); }
  });
  document.addEventListener('mousedown', hideTip, true);
  document.addEventListener('focusout', hideTip);
  document.addEventListener('wheel', hideTip, { passive: true, capture: true });

  // ---------- empty state ----------
  function emptyState(host, { icon: name = 'info', title, text, action, tone } = {}) {
    const box = mk('div', `empty-state${tone ? ` ${tone}` : ''}`);
    const badge = mk('div', 'empty-ico');
    badge.append(ic(name, 22));
    box.append(badge);
    if (title) box.append(mk('h3', null, title));
    if (text) box.append(mk('p', null, text));
    if (action) {
      const b = mk('button', `btn ${action.kind || 'secondary'}`);
      b.type = 'button';
      if (action.icon) b.append(ic(action.icon, 16));
      b.append(mk('span', null, action.label));
      b.addEventListener('click', action.onClick);
      box.append(b);
    }
    host.replaceChildren(box);
    return box;
  }

  // ---------- confirm dialog ----------
  function confirmDialog({ title = 'Are you sure?', message = '', confirmLabel = 'OK', cancelLabel = 'Cancel', danger = false } = {}) {
    return new Promise((resolve) => {
      closeMenu();
      const back = mk('div', 'dialog-back');
      const dlg = mk('div', `dialog${danger ? ' danger' : ''}`);
      dlg.setAttribute('role', 'alertdialog');
      dlg.setAttribute('aria-modal', 'true');
      const head = mk('div', 'dialog-head');
      const badge = mk('div', 'dialog-ico');
      badge.append(ic(danger ? 'alert' : 'info', 18));
      const h = mk('h2', null, title);
      h.id = `dlg-${Date.now()}`;
      dlg.setAttribute('aria-labelledby', h.id);
      head.append(badge, h);
      const body = mk('p', 'dialog-msg', message);
      body.id = `${h.id}-msg`;
      if (message) dlg.setAttribute('aria-describedby', body.id);
      const actions = mk('div', 'dialog-actions');
      const cancel = mk('button', 'btn secondary', cancelLabel);
      const ok = mk('button', `btn ${danger ? 'danger-solid' : 'primary'}`, confirmLabel);
      cancel.type = ok.type = 'button';
      actions.append(cancel, ok);
      dlg.append(head);
      if (message) dlg.append(body);
      dlg.append(actions);
      back.append(dlg);
      document.body.append(back);
      requestAnimationFrame(() => back.classList.add('open'));

      const prevFocus = document.activeElement;
      (danger ? cancel : ok).focus();
      const other = () => (document.activeElement === ok ? cancel : ok).focus();
      const releasePad = padScope('dialog', {
        left: other, right: other,
        confirm: () => done(document.activeElement === ok),
        back: () => done(false),
      });
      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        release();
        releasePad();
        back.classList.remove('open');
        back.classList.add('closing');
        setTimeout(() => back.remove(), 160);
        prevFocus?.focus?.({ preventScroll: true });
        resolve(v);
      };
      const release = ownKeys((e) => {
        if (e.key === 'Escape') { e.preventDefault(); done(false); }
        else if (e.key === 'Enter') { e.preventDefault(); done(document.activeElement !== cancel); }
        else if (e.key === 'Tab' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); other(); }
      });
      cancel.addEventListener('click', () => done(false));
      ok.addEventListener('click', () => done(true));
      back.addEventListener('mousedown', (e) => { if (e.target === back) done(false); });
    });
  }

  // ---------- button ----------
  // UI.button({ label, icon, cls: 'primary' | 'secondary' | 'ghost' | 'danger' | 'icon …', tip, onClick, disabled })
  // Icon-only buttons get the tip as their accessible name.
  function button({ label, icon: iconName, iconSize = 16, cls = 'secondary', tip, onClick, disabled = false, type = 'button' } = {}) {
    const b = mk('button', `btn ${cls}`.trim());
    b.type = type;
    if (iconName) b.append(ic(iconName, iconSize));
    if (label) b.append(mk('span', null, label));
    if (tip) { b.dataset.tip = tip; if (!label) b.setAttribute('aria-label', tip); }
    if (onClick) b.addEventListener('click', onClick);
    b.disabled = !!disabled;
    return b;
  }

  window.UI = { button, dropdown, openMenu, closeMenu, menuItem, emptyState, placeNear, ownKeys, padScope };
  window.confirmDialog = confirmDialog;
})();
