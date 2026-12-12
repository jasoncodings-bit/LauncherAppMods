// Full-window launch transition shown while a game starts.
//   LaunchFX.start(g) -> { done(result) }   result = { ok, error? }
(() => {
  const ENTER_MS = 350;
  const MIN_VISIBLE_MS = 1400;
  const HOLD_OK_MS = 650;
  const EXIT_MS = 400;
  const HARD_TIMEOUT_MS = 8000;
  // Store clients that take over after we hand off the launch.
  const HANDOFF = { steam: 'Steam', shortcut: 'Steam', epic: 'Epic Games', ubisoft: 'Ubisoft Connect' };

  const mk = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const urlsOf = (fn, g) => { try { return typeof fn === 'function' ? fn(g) || [] : []; } catch { return []; } };
  const loadFirst = (urls) => (typeof window.firstLoading === 'function' && urls.length ? window.firstLoading(urls) : Promise.resolve(null));
  const hueOf = (s) => { try { return typeof window.hue === 'function' ? window.hue(s) : 220; } catch { return 220; } };

  let active = null;

  function start(g) {
    if (!g) return null;
    if (active) active.destroy();

    const app = document.getElementById('app');
    const isCouch = !!window.couch?.isOpen;
    const h = hueOf(g.name || '');
    const root = mk('div', 'lfx' + (reduced() ? ' lfx-reduced' : '') + (isCouch ? ' lfx-couch' : ''));
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    root.style.setProperty('--lfx-hue', h);

    const stage = mk('div', 'lfx-stage');
    const grad = mk('div', 'lfx-art lfx-grad');
    stage.append(grad);
    const shade = mk('div', 'lfx-shade');

    const content = mk('div', 'lfx-content');
    const eyebrow = mk('div', 'lfx-eyebrow', 'Launching');
    const titleWrap = mk('div', 'lfx-title-wrap');
    const title = mk('h1', 'lfx-title', g.name || 'Game');
    titleWrap.append(title);
    const status = mk('div', 'lfx-status', '');
    const bar = mk('div', 'lfx-bar');
    const fill = mk('div', 'lfx-bar-fill');
    bar.append(fill);
    const hint = mk('div', 'lfx-hint', 'Click or press Esc to dismiss');
    content.append(eyebrow, titleWrap, bar, status);
    root.append(stage, shade, content, hint);
    document.body.append(root);

    const t0 = performance.now();
    const timers = new Set();
    const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };
    let closing = false;
    let finished = false;
    let destroyed = false;

    // Art arrives asynchronously; crossfade it over the gradient when ready.
    const addArt = (url, cls) => {
      if (!url || destroyed) return;
      const im = mk('div', 'lfx-art ' + cls);
      im.style.backgroundImage = `url("${String(url).replace(/"/g, '%22')}")`;
      stage.append(im);
      requestAnimationFrame(() => requestAnimationFrame(() => im.classList.add('lfx-in')));
    };
    const heroes = urlsOf(window.heroUrls, g);
    if (heroes.length) {
      loadFirst(heroes).then((u) => (u ? addArt(u, 'lfx-hero') : loadFirst(urlsOf(window.coverUrls, g)).then((c) => addArt(c, 'lfx-cover'))));
    } else {
      loadFirst(urlsOf(window.coverUrls, g)).then((c) => addArt(c, 'lfx-cover'));
    }
    loadFirst(urlsOf(window.logoUrls, g)).then((u) => {
      if (!u || destroyed || finished) return;
      const logo = mk('img', 'lfx-logo');
      logo.alt = g.name || '';
      logo.src = u;
      titleWrap.replaceChildren(logo);
      requestAnimationFrame(() => logo.classList.add('lfx-in'));
    });

    if (app && !isCouch) app.classList.add('lfx-behind');
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('lfx-open')));

    const destroy = () => {
      if (destroyed) return;
      destroyed = true;
      timers.forEach(clearTimeout);
      timers.clear();
      releaseKeys();
      releasePad();
      root.remove();
      if (app && (!active || active.root === root)) app.classList.remove('lfx-behind');
      if (active && active.root === root) active = null;
    };

    const close = () => {
      if (closing || destroyed) return;
      closing = true;
      releaseKeys();
      releasePad();
      root.classList.remove('lfx-open');
      root.classList.add('lfx-closing');
      if (app) app.classList.remove('lfx-behind');
      later(destroy, EXIT_MS);
    };

    const releaseKeys = window.UI?.ownKeys ? window.UI.ownKeys((e) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); close(); }
    }) : () => {};
    const releasePad = window.UI?.padScope ? window.UI.padScope('launch', { back: close, confirm: close }) : () => {};
    root.addEventListener('click', close);
    const hardTimeout = later(close, HARD_TIMEOUT_MS);

    const done = (r) => {
      if (finished || destroyed) return;
      finished = true;
      const elapsed = performance.now() - t0;
      if (r && r.ok) {
        root.classList.add('lfx-ok');
        const via = HANDOFF[g.source];
        status.textContent = via ? `Handed off to ${via}` : 'Game started';
        later(close, Math.max(HOLD_OK_MS, MIN_VISIBLE_MS - elapsed));
      } else {
        root.classList.add('lfx-err');
        eyebrow.textContent = 'Launch failed';
        titleWrap.replaceChildren(mk('h1', 'lfx-title lfx-title-err', `Couldn't start ${g.name || 'the game'}`));
        status.textContent = (r && r.error) || 'Something went wrong.';
        // Errors stay up until dismissed (click or Esc) so the message can be read.
        clearTimeout(hardTimeout);
        timers.delete(hardTimeout);
      }
    };

    active = { root, destroy };
    return { done, close };
  }

  window.LaunchFX = { start };
})();
