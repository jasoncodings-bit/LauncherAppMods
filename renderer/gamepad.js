// Shared gamepad input for Launchpad.
// One poller for every UI: reads all connected pads (standard mapping), applies
// deadzones, edge detection and key repeat with acceleration, and emits semantic
// actions to whichever UI context is on top of the context stack.
//
//   gamepad.on(action, fn, context = 'library')  -> returns an unsubscribe fn
//       context '*' receives the action no matter which context is active.
//   gamepad.pushContext(name) / gamepad.popContext(name) / gamepad.context
//   gamepad.dispatch(action)          simulate an action (tests, mouse hints)
//   gamepad.connected, gamepad.style  ('xbox' | 'playstation')
//   gamepad.onChange(fn)              connection / label style changed
//   gamepad.glyph(button)             inline SVG for a, b, x, y, lb, rb, lt, rt, view, menu, dpad
//   gamepad.label(button)             text label for a button in the current style
//
// Actions: up down left right confirm back secondary favorite tab-left tab-right
//          page-left page-right menu view couch
(() => {
  // standard mapping indices
  const B = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, VIEW: 8, MENU: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15, GUIDE: 16 };
  const PRESS_BUTTONS = { [B.A]: 'confirm', [B.B]: 'back', [B.X]: 'secondary', [B.Y]: 'favorite', [B.LB]: 'tab-left', [B.RB]: 'tab-right', [B.LT]: 'page-left', [B.RT]: 'page-right' };
  const DIRS = ['up', 'down', 'left', 'right'];

  const STICK_DEADZONE = 0.22;   // radial, ignores drift
  const STICK_ON = 0.55;         // past the deadzone, counts as a press
  const STICK_OFF = 0.4;         // hysteresis so it doesn't chatter
  const TRIGGER_ON = 0.5;
  const REPEAT_DELAY = 360;      // ms before the first repeat
  const REPEAT_START = 150;      // first repeat interval
  const REPEAT_MIN = 45;         // fastest repeat interval
  const REPEAT_ACCEL = 0.86;     // each repeat gets this much faster

  const handlers = new Map();    // action -> [{ fn, ctx }]
  const changeFns = new Set();
  const stack = ['library'];

  const api = {
    connected: false,
    style: 'xbox',
    get context() { return stack[stack.length - 1]; },
    on(action, fn, ctx = 'library') {
      if (!handlers.has(action)) handlers.set(action, []);
      const h = { fn, ctx };
      handlers.get(action).push(h);
      return () => { const l = handlers.get(action); const i = l.indexOf(h); if (i >= 0) l.splice(i, 1); };
    },
    pushContext(name) { stack.push(name); },
    popContext(name) {
      const i = stack.lastIndexOf(name);
      if (i > 0) stack.splice(i, 1); // the base context stays
    },
    dispatch,
    onChange(fn) { changeFns.add(fn); return () => changeFns.delete(fn); },
    glyph,
    label,
    styleFromId,
  };
  window.gamepad = api;

  function dispatch(action) {
    const top = api.context;
    let handled = false;
    for (const h of handlers.get(action) || []) {
      if (h.ctx === top || h.ctx === '*') {
        handled = true;
        try { h.fn(action); } catch (e) { console.error('gamepad handler', action, e); }
      }
    }
    return handled;
  }

  // ---------- controller type / labels ----------
  function styleFromId(id = '') {
    const s = id.toLowerCase();
    if (/054c|playstation|dualsense|dualshock|wireless controller|ps[345] /.test(s)) return 'playstation';
    return 'xbox'; // XInput, Xbox, and generic pads use Xbox-style labels
  }

  const LABELS = {
    xbox: { a: 'A', b: 'B', x: 'X', y: 'Y', lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT', view: 'View', menu: 'Menu', dpad: 'D-pad' },
    playstation: { a: 'Cross', b: 'Circle', x: 'Square', y: 'Triangle', lb: 'L1', rb: 'R1', lt: 'L2', rt: 'R2', view: 'Create', menu: 'Options', dpad: 'D-pad' },
  };
  function label(btn) { return LABELS[api.style][btn] || btn; }

  const XBOX_COLORS = { a: '#3ddc84', b: '#ff5a5a', x: '#4aa8ff', y: '#ffc93d' };
  const PS_COLOR = { a: '#8fb6ff', b: '#ff7a8a', x: '#e9a2ff', y: '#4fe3c1' };
  function glyph(btn, style = api.style) {
    const svg = (inner, w = 24) => `<svg class="pad-glyph" viewBox="0 0 ${w} 24" width="${w}" height="24" aria-hidden="true">${inner}</svg>`;
    const face = (inner) => svg(`<circle cx="12" cy="12" r="11" fill="#1b2130" stroke="rgba(255,255,255,.28)" stroke-width="1.2"/>${inner}`);
    const pill = (text) => {
      const w = Math.max(30, 10 + text.length * 8);
      return svg(`<rect x=".6" y="3" width="${w - 1.2}" height="18" rx="6" fill="#1b2130" stroke="rgba(255,255,255,.28)" stroke-width="1.2"/><text x="${w / 2}" y="16.2" text-anchor="middle" font-size="10.5" font-weight="700" font-family="Segoe UI, sans-serif" fill="#e8ecf4">${text}</text>`, w);
    };
    if (btn === 'dpad') {
      return svg('<path d="M9 2h6v7h7v6h-7v7H9v-7H2V9h7z" fill="#1b2130" stroke="rgba(255,255,255,.35)" stroke-width="1.2" stroke-linejoin="round"/><circle cx="12" cy="12" r="1.6" fill="rgba(255,255,255,.5)"/>');
    }
    if (btn === 'view' || btn === 'menu') {
      if (style === 'playstation') return pill(btn === 'view' ? 'CREATE' : 'OPTIONS');
      const icon = btn === 'view'
        ? '<rect x="7" y="8" width="7" height="6" rx="1" fill="none" stroke="#e8ecf4" stroke-width="1.5"/><rect x="10" y="10.5" width="7" height="6" rx="1" fill="#1b2130" stroke="#e8ecf4" stroke-width="1.5"/>'
        : '<path d="M7 8.5h10M7 12h10M7 15.5h10" stroke="#e8ecf4" stroke-width="1.6" stroke-linecap="round"/>';
      return face(icon);
    }
    if (['lb', 'rb', 'lt', 'rt'].includes(btn)) return pill(LABELS[style][btn]);
    if (style === 'playstation') {
      const c = PS_COLOR[btn];
      const shapes = {
        a: `<path d="M7.5 7.5l9 9M16.5 7.5l-9 9" stroke="${c}" stroke-width="2" stroke-linecap="round"/>`,
        b: `<circle cx="12" cy="12" r="5" fill="none" stroke="${c}" stroke-width="2"/>`,
        x: `<rect x="7.3" y="7.3" width="9.4" height="9.4" fill="none" stroke="${c}" stroke-width="2"/>`,
        y: `<path d="M12 6.8l5.6 9.4H6.4z" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round"/>`,
      };
      return face(shapes[btn] || '');
    }
    return face(`<text x="12" y="16.4" text-anchor="middle" font-size="12.5" font-weight="800" font-family="Segoe UI, sans-serif" fill="${XBOX_COLORS[btn] || '#e8ecf4'}">${(LABELS.xbox[btn] || '?')}</text>`);
  }

  // ---------- polling ----------
  const prev = { buttons: [], dir: null };
  const repeat = { dir: null, next: 0, interval: REPEAT_START };
  let chordFired = false;   // View+Start pressed together: don't also send view/menu
  let running = false;
  let knownPads = new Map(); // index -> id

  const pads = () => [...(navigator.getGamepads?.() || [])].filter((p) => p && p.connected !== false);

  function notifyChange() { for (const fn of changeFns) { try { fn(api); } catch (e) { console.error(e); } } }
  const say = (msg) => window.toast?.(msg);

  function checkConnections() {
    const list = pads();
    const now = new Map(list.map((p) => [p.index, p.id]));
    for (const [i, id] of now) {
      if (!knownPads.has(i)) {
        const st = styleFromId(id);
        say(`${st === 'playstation' ? 'PlayStation' : 'Xbox'} controller connected`);
        api.style = st;
      }
    }
    for (const i of knownPads.keys()) if (!now.has(i)) say('Controller disconnected');
    const changed = now.size !== knownPads.size || [...now.keys()].some((i) => !knownPads.has(i));
    knownPads = now;
    const was = api.connected;
    api.connected = now.size > 0;
    if (changed || was !== api.connected) notifyChange();
    if (api.connected && !running) { running = true; requestAnimationFrame(poll); }
  }

  function stickDir(x, y, current) {
    const mag = Math.hypot(x, y);
    if (mag < STICK_DEADZONE) return null;
    const scaled = Math.min(1, (mag - STICK_DEADZONE) / (1 - STICK_DEADZONE));
    const horiz = Math.abs(x) >= Math.abs(y);
    const dir = horiz ? (x < 0 ? 'left' : 'right') : (y < 0 ? 'up' : 'down');
    if (dir === current) return scaled >= STICK_OFF ? dir : null;
    return scaled >= STICK_ON ? dir : null;
  }

  function readState(list) {
    const buttons = [];
    let stickX = 0, stickY = 0, lastUsed = null;
    for (const p of list) {
      p.buttons.forEach((b, i) => {
        const on = i === B.LT || i === B.RT ? (b.value ?? 0) > TRIGGER_ON || b.pressed : b.pressed;
        if (on) { buttons[i] = true; lastUsed = p; }
      });
      const x = p.axes[0] || 0, y = p.axes[1] || 0;
      if (Math.hypot(x, y) > Math.hypot(stickX, stickY)) { stickX = x; stickY = y; }
      if (Math.hypot(x, y) > STICK_DEADZONE) lastUsed = p;
    }
    let dir = buttons[B.UP] ? 'up' : buttons[B.DOWN] ? 'down' : buttons[B.LEFT] ? 'left' : buttons[B.RIGHT] ? 'right' : null;
    if (!dir) dir = stickDir(stickX, stickY, prev.dir);
    return { buttons, dir, lastUsed };
  }

  function poll(t) {
    if (!step(t)) { running = false; return; }
    requestAnimationFrame(poll);
  }

  // One input frame. Returns false when no pad is connected (stops the loop).
  function step(t) {
    const list = pads();
    if (!list.length) { prev.buttons = []; prev.dir = null; return false; }
    const s = readState(list);

    // Ignore input while the launcher isn't focused (e.g. you're in a game), and
    // swallow anything still held when focus comes back.
    if (!document.hasFocus() || document.hidden) {
      prev.buttons = s.buttons; prev.dir = s.dir; repeat.dir = null;
      return true;
    }

    if (s.lastUsed) {
      const st = styleFromId(s.lastUsed.id);
      if (st !== api.style) { api.style = st; notifyChange(); }
    }

    const down = (i) => s.buttons[i] && !prev.buttons[i];
    const up = (i) => !s.buttons[i] && prev.buttons[i];

    // directions with repeat + acceleration
    if (s.dir !== prev.dir) {
      repeat.dir = s.dir;
      if (s.dir) { repeat.next = t + REPEAT_DELAY; repeat.interval = REPEAT_START; dispatch(s.dir); }
    } else if (s.dir && t >= repeat.next) {
      dispatch(s.dir);
      repeat.next = t + repeat.interval;
      repeat.interval = Math.max(REPEAT_MIN, repeat.interval * REPEAT_ACCEL);
    }

    for (const [i, action] of Object.entries(PRESS_BUTTONS)) if (down(+i)) dispatch(action);

    // View + Start chord, or the Guide button when the browser exposes it
    if (s.buttons[B.VIEW] && s.buttons[B.MENU] && (down(B.VIEW) || down(B.MENU))) { chordFired = true; dispatch('couch'); }
    if (down(B.GUIDE)) dispatch('couch');
    // View / Menu alone fire on release so the chord can win
    if (up(B.VIEW) && !chordFired) dispatch('view');
    if (up(B.MENU) && !chordFired) dispatch('menu');
    if (!s.buttons[B.VIEW] && !s.buttons[B.MENU]) chordFired = false;

    prev.buttons = s.buttons;
    prev.dir = s.dir;
    return true;
  }
  api._step = step; // tests: run one input frame at a given time

  window.addEventListener('gamepadconnected', checkConnections);
  window.addEventListener('gamepaddisconnected', checkConnections);
  // Chromium only reports some pads after their first input; a cheap periodic check catches them
  setInterval(checkConnections, 1500);
  // first check after the page (and window.toast) is ready
  window.addEventListener('DOMContentLoaded', () => {
    const list = pads();
    knownPads = new Map(list.map((p) => [p.index, p.id])); // already plugged in: no toast
    if (list[0]) api.style = styleFromId(list[0].id);
    checkConnections();
  });
})();
