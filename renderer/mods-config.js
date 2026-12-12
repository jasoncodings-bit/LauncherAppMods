// BepInEx config editor: every .cfg in a game's BepInEx\config folder, edited as a form
// (switches, dropdowns, number and text fields) or as plain text.
(function () {
  const s = {
    gameId: null,
    files: [], // from lp.listModConfigs
    rel: null, // selected file
    file: null, // { rel, text, stamp, plugin, version, guid, sections }
    edits: new Map(), // "section\u0000key" -> new value
    text: null, // edited text in Text mode (null = untouched)
    mode: 'form', // 'form' | 'text'
    query: '',
    loading: false,
    saving: false,
    error: null,
  };
  let release = null, prevFocus = null;

  const K = (sec, key) => `${sec}\u0000${key}`;
  const dirty = () => s.edits.size > 0 || (s.text != null && s.file && s.text !== s.file.text);
  const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const game = () => state.games.find((g) => g.id === s.gameId);
  // "MaxCorpseCount" or "max_corpse_count" reads as "Max corpse count"
  const humanize = (key) => {
    const words = String(key).replace(/[_.\-]+/g, ' ')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .trim().split(/\s+/);
    return words.map((w, i) => (/^[A-Z0-9]{2,}$/.test(w) ? w : i ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1))).join(' ');
  };

  function btn(label, cls, fn, opts = {}) {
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

  async function confirmDiscard() {
    if (!dirty()) return true;
    return confirmDialog({ title: 'Discard unsaved changes?', message: `Your changes to ${s.file?.plugin || s.rel} haven’t been saved.`, confirmLabel: 'Discard', danger: true });
  }

  // ---------- open / close ----------
  async function open(gameId, opts = {}) {
    s.gameId = gameId;
    s.files = []; s.rel = null; s.file = null; s.edits.clear(); s.text = null; s.query = ''; s.error = null; s.mode = 'form';
    s.loading = true;
    const back = $('#cfgBack');
    if (back.hidden) {
      prevFocus = document.activeElement;
      const keys = UI.ownKeys((e) => {
        if (e.key === 'Escape') { e.preventDefault(); close(); }
        else if (e.key === 's' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
      });
      const pad = UI.padScope('config', {
        back: close,
        up: () => $('#cfgMain')?.scrollBy({ top: -160, behavior: 'smooth' }),
        down: () => $('#cfgMain')?.scrollBy({ top: 160, behavior: 'smooth' }),
      });
      release = () => { keys(); pad(); };
    }
    back.hidden = false;
    draw();
    $('#cfgPanel').focus();
    const r = await lp.listModConfigs(gameId);
    s.loading = false;
    if (!r.ok) { s.error = r.error; return draw(); }
    s.files = r.files;
    const hint = norm(opts.hint);
    const pick = (hint && r.files.find((f) => !f.core && (norm(f.name).includes(hint) || hint.includes(norm(f.name)) || norm(f.guid).includes(hint))))
      || r.files.find((f) => !f.core) || r.files[0];
    if (pick) await select(pick.rel, true);
    else draw();
  }

  async function close() {
    if (!(await confirmDiscard())) return;
    $('#cfgBack').hidden = true;
    s.gameId = null;
    release?.(); release = null;
    if (prevFocus?.isConnected) prevFocus.focus({ preventScroll: true });
  }

  async function select(rel, skipConfirm) {
    if (!skipConfirm && rel !== s.rel && !(await confirmDiscard())) return;
    s.rel = rel; s.file = null; s.edits.clear(); s.text = null; s.error = null; s.loading = true;
    draw();
    const r = await lp.readModConfig(s.gameId, rel);
    if (s.rel !== rel) return;
    s.loading = false;
    if (r.ok) s.file = r.file; else s.error = r.error;
    draw();
    const main = $('#cfgMain');
    if (main) main.scrollTop = 0;
  }

  async function reload() {
    if (!(await confirmDiscard())) return;
    const r = await lp.listModConfigs(s.gameId);
    if (r.ok) s.files = r.files;
    if (s.rel && s.files.some((f) => f.rel === s.rel)) await select(s.rel, true);
    else { s.rel = null; s.file = null; draw(); }
  }

  async function save() {
    if (!s.file || !dirty() || s.saving) return;
    const bad = [...s.edits.entries()].map(([k, v]) => invalid(k, v)).find(Boolean);
    if (s.mode === 'form' && bad) return toast(bad, true);
    s.saving = true;
    draw();
    const opts = s.mode === 'text' && s.text != null
      ? { text: s.text }
      : { changes: [...s.edits.entries()].map(([k, value]) => { const [section, key] = k.split('\u0000'); return { section, key, value }; }) };
    const r = await lp.saveModConfig(s.gameId, s.rel, opts, s.file.stamp);
    s.saving = false;
    if (r.ok) {
      s.file = r.file; s.edits.clear(); s.text = null;
      const f = s.files.find((x) => x.rel === s.rel);
      if (f) f.settings = r.file.sections.reduce((n, x) => n + x.entries.length, 0);
      toast(`Saved ${r.file.plugin || s.rel}${state.running.has(s.gameId) ? '. Restart the game to apply it.' : ''}`);
    } else toast(r.error, true);
    draw();
  }

  // ---------- validation ----------
  function entryFor(k) {
    const [section, key] = k.split('\u0000');
    return s.file?.sections.find((x) => x.name === section)?.entries.find((e) => e.key === key);
  }
  function invalid(k, v) {
    const e = entryFor(k);
    if (!e) return null;
    if (e.kind === 'int' || e.kind === 'number') {
      const n = Number(v);
      if (String(v).trim() === '' || !Number.isFinite(n)) return `${e.key} needs a number.`;
      if (e.kind === 'int' && !Number.isInteger(n)) return `${e.key} needs a whole number.`;
      if (e.range && (n < e.range.min || n > e.range.max)) return `${e.key} must be between ${e.range.min} and ${e.range.max}.`;
    }
    return null;
  }

  // ---------- drawing ----------
  function draw() {
    const panel = $('#cfgPanel');
    if (!panel || $('#cfgBack').hidden) return;
    const keepScroll = $('#cfgMain')?.scrollTop || 0;
    const g = game();

    // header
    const head = el('div', 'cfg-head');
    const title = el('div', 'cfg-title');
    title.append(el('h2', null, 'Mod settings'), el('p', null, g ? g.name : ''));
    const tools = el('div', 'cfg-tools');
    tools.append(
      btn('Reload', 'secondary small', reload, { icon: 'refresh', disabled: s.loading || s.saving, title: 'Read the files again from disk' }),
      btn('Config folder', 'secondary small', async () => { const r = await lp.openBepInEx(s.gameId, 'config'); if (!r.ok) toast(r.error, true); }, { icon: 'folder' }),
    );
    const x = btn('', 'icon subtle', close, { icon: 'x', title: 'Close (Esc)' });
    x.setAttribute('aria-label', 'Close settings');
    tools.append(x);
    head.append(title, tools);

    // file list
    const side = el('nav', 'cfg-side');
    side.setAttribute('aria-label', 'Config files');
    for (const f of s.files) {
      const b = el('button', `cfg-file${f.rel === s.rel ? ' active' : ''}${f.core ? ' core' : ''}`);
      b.type = 'button';
      b.append(el('b', null, f.name));
      b.append(el('small', null, [f.core ? 'Loader settings' : f.version && `v${f.version}`, `${f.settings} setting${f.settings === 1 ? '' : 's'}`].filter(Boolean).join(' · ')));
      b.dataset.tip = `BepInEx\\config\\${f.rel}`;
      b.addEventListener('click', () => select(f.rel));
      side.append(b);
    }

    // main
    const main = el('div', 'cfg-main');
    main.id = 'cfgMain';
    if (s.loading && !s.file) {
      const l = el('div', 'mm-loading'); l.append(el('span', 'spinner'), el('span', null, 'Reading config…')); main.append(l);
    } else if (s.error && !s.file) {
      const box = el('div', 'mm-empty'); UI.emptyState(box, { icon: 'alert', tone: 'error', title: 'Couldn’t read the config', text: s.error }); main.append(box);
    } else if (!s.files.length) {
      const box = el('div', 'mm-empty');
      UI.emptyState(box, { icon: 'settings', title: 'No config files yet', text: 'Mods create their config file the first time the game runs with them. Start the game once, close it, then come back.' });
      main.append(box);
    } else if (s.file) main.append(...fileView());

    // footer
    const foot = el('div', 'cfg-foot');
    if (s.file) {
      const n = s.mode === 'form' ? s.edits.size : 0;
      const msg = dirty() ? (n ? `${n} unsaved change${n === 1 ? '' : 's'}` : 'Unsaved changes') : 'All changes saved';
      foot.append(el('span', `cfg-status${dirty() ? ' dirty' : ''}`, msg));
      const acts = el('div', 'cfg-foot-actions');
      acts.append(
        btn('Discard', 'secondary', () => { s.edits.clear(); s.text = null; draw(); }, { disabled: !dirty() || s.saving }),
        btn(s.saving ? 'Saving…' : 'Save', 'primary', save, { disabled: !dirty() || s.saving, busy: s.saving, icon: 'check', title: 'Ctrl+S' }),
      );
      foot.append(acts);
    }

    const body = el('div', 'cfg-body');
    body.append(side, main);
    panel.replaceChildren(head, body, foot);
    if (!s.files.length) side.hidden = true;
    main.scrollTop = keepScroll;
  }

  function fileView() {
    const f = s.file;
    const out = [];
    const top = el('div', 'cfg-file-head');
    const h = el('h3', null, f.plugin || s.files.find((x) => x.rel === s.rel)?.name || s.rel);
    if (f.version) h.append(el('small', null, `v${f.version}`));
    top.append(h);
    const meta = el('p', 'cfg-path', `BepInEx\\config\\${s.rel}${f.guid ? `  ·  ${f.guid}` : ''}`);
    top.append(meta);

    const bar = el('div', 'cfg-bar');
    const tabs = el('div', 'segmented cfg-tabs');
    tabs.setAttribute('role', 'tablist');
    for (const [id, label] of [['form', 'Settings'], ['text', 'Text']]) {
      const t = el('button', `cfg-tab${s.mode === id ? ' active' : ''}`, label);
      t.type = 'button';
      t.setAttribute('role', 'tab');
      t.setAttribute('aria-selected', String(s.mode === id));
      t.addEventListener('click', async () => {
        if (s.mode === id) return;
        if (dirty() && !(await confirmDialog({ title: 'Discard unsaved changes?', message: 'Switching views drops changes you haven’t saved.', confirmLabel: 'Discard', danger: true }))) return;
        s.edits.clear(); s.text = null; s.mode = id; draw();
      });
      tabs.append(t);
    }
    bar.append(tabs);
    if (s.mode === 'form') {
      const search = el('input', 'input cfg-search');
      search.type = 'search';
      search.placeholder = 'Filter settings';
      search.value = s.query;
      search.addEventListener('input', () => { s.query = search.value; const pos = search.selectionStart; draw(); const n = $('.cfg-search'); n?.focus(); n?.setSelectionRange(pos, pos); });
      bar.append(search);
    }
    top.append(bar);
    if (state.running.has(s.gameId))
      top.append(el('div', 'cfg-warn', 'The game is running. Changes apply the next time it starts, and the game may overwrite them when it closes. Close the game first to be safe.'));
    out.push(top);

    if (s.mode === 'text') {
      const ta = el('textarea', 'cfg-text');
      ta.spellcheck = false;
      ta.value = s.text != null ? s.text : f.text;
      ta.addEventListener('input', () => {
        const was = dirty();
        s.text = ta.value;
        if (was !== dirty()) refreshFoot();
      });
      out.push(ta);
      return out;
    }

    const q = s.query.trim().toLowerCase();
    let shown = 0;
    for (const sec of f.sections) {
      const entries = sec.entries.filter((e) => !q || `${sec.name} ${e.key} ${e.description}`.toLowerCase().includes(q));
      if (!entries.length) continue;
      const box = el('section', 'cfg-section');
      if (sec.name) box.append(el('h4', null, sec.name));
      for (const e of entries) { box.append(row(sec.name, e)); shown++; }
      out.push(box);
    }
    if (!shown) out.push(el('p', 'mm-note', q ? 'No settings match your filter.' : 'This file has no settings.'));
    return out;
  }

  function refreshFoot() {
    const st = $('.cfg-status');
    if (!st) return;
    const n = s.mode === 'form' ? s.edits.size : 0;
    st.textContent = dirty() ? (n ? `${n} unsaved change${n === 1 ? '' : 's'}` : 'Unsaved changes') : 'All changes saved';
    st.classList.toggle('dirty', dirty());
    const [discard, saveBtn] = document.querySelectorAll('.cfg-foot-actions .btn');
    if (discard) discard.disabled = !dirty() || s.saving;
    if (saveBtn) saveBtn.disabled = !dirty() || s.saving;
  }

  function row(section, e) {
    const k = K(section, e.key);
    const value = s.edits.has(k) ? s.edits.get(k) : e.value;
    const changed = s.edits.has(k);
    const r = el('div', `cfg-row${changed ? ' changed' : ''}`);
    const info = el('div', 'cfg-info');
    const label = humanize(e.key);
    const name = el('label', 'cfg-key', label);
    if (label !== e.key) name.dataset.tip = e.key;
    const id = `cfg-${Math.random().toString(36).slice(2, 9)}`;
    name.htmlFor = id;
    info.append(name);
    if (e.description) info.append(el('p', 'cfg-desc', e.description));
    const facts = [];
    if (label !== e.key) facts.push(e.key);
    if (e.type) facts.push(e.type);
    if (e.range) facts.push(`${e.range.min} to ${e.range.max}`);
    if (e.default != null) facts.push(`Default: ${e.default === '' ? '(empty)' : e.default}`);
    if (facts.length) info.append(el('span', 'cfg-facts', facts.join(' · ')));

    const set = (v) => {
      if (v === e.value) s.edits.delete(k); else s.edits.set(k, v);
      r.classList.toggle('changed', s.edits.has(k));
      const bad = s.edits.has(k) ? invalid(k, v) : null;
      r.classList.toggle('bad', !!bad);
      err.textContent = bad || '';
      resetB.hidden = e.default == null || v === e.default;
      refreshFoot();
    };

    const ctl = el('div', 'cfg-ctl');
    const err = el('span', 'cfg-err');
    let input;
    if (e.kind === 'bool') {
      const on = /^true$/i.test(value);
      input = el('button', `mm-switch${on ? ' on' : ''}`);
      input.type = 'button';
      input.setAttribute('role', 'switch');
      input.setAttribute('aria-checked', String(on));
      input.append(el('span'));
      input.addEventListener('click', () => {
        const nowOn = !input.classList.contains('on');
        input.classList.toggle('on', nowOn);
        input.setAttribute('aria-checked', String(nowOn));
        set(nowOn ? 'true' : 'false');
      });
    } else if (e.kind === 'enum') {
      input = el('select', 'input cfg-input');
      const opts = e.acceptable.includes(value) ? e.acceptable : [value, ...e.acceptable];
      for (const o of opts) { const op = el('option', null, o); op.value = o; input.append(op); }
      input.value = value;
      input.addEventListener('change', () => set(input.value));
    } else {
      input = el('input', `input cfg-input${e.kind === 'text' ? ' wide' : ''}`);
      input.value = value;
      if (e.kind !== 'text') { input.inputMode = e.kind === 'int' ? 'numeric' : 'decimal'; input.classList.add('num'); }
      if (e.flags) input.placeholder = 'Comma-separated';
      input.spellcheck = false;
      input.addEventListener('input', () => set(input.value));
      if (e.range && e.kind !== 'text') {
        const slider = el('input', 'cfg-range');
        slider.type = 'range';
        slider.min = e.range.min; slider.max = e.range.max;
        slider.step = e.kind === 'int' ? 1 : (e.range.max - e.range.min) / 100 || 'any';
        slider.value = Number(value);
        slider.tabIndex = -1;
        slider.addEventListener('input', () => {
          const v = e.kind === 'int' ? String(Math.round(+slider.value)) : String(+(+slider.value).toFixed(4));
          input.value = v; set(v);
        });
        input.addEventListener('input', () => { if (Number.isFinite(+input.value)) slider.value = input.value; });
        ctl.append(slider);
      }
    }
    input.id = id;
    ctl.prepend(input);
    const resetB = btn('', 'icon subtle small cfg-reset', () => {
      const v = e.default;
      if (e.kind === 'bool') { const on = /^true$/i.test(v); input.classList.toggle('on', on); input.setAttribute('aria-checked', String(on)); }
      else input.value = v;
      const sl = ctl.querySelector('.cfg-range'); if (sl) sl.value = Number(v);
      set(v);
    }, { icon: 'refresh', title: `Reset to default (${e.default})` });
    resetB.setAttribute('aria-label', 'Reset to default');
    resetB.hidden = e.default == null || value === e.default;
    ctl.append(resetB);

    const bad = changed ? invalid(k, value) : null;
    if (bad) { r.classList.add('bad'); err.textContent = bad; }
    const right = el('div', 'cfg-right');
    right.append(ctl, err);
    r.append(info, right);
    return r;
  }

  // ---------- wiring ----------
  const back = el('div');
  back.id = 'cfgBack';
  back.hidden = true;
  const panel = el('div', 'cfg-panel');
  panel.id = 'cfgPanel';
  panel.tabIndex = -1;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', 'Mod settings');
  back.append(panel);
  document.body.append(back);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });

  window.ConfigUI = { open, close, isOpen: () => !back.hidden };
})();
