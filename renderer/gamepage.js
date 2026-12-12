// Game details page. Opens over the library (#gameView) for one game; the library stays
// rendered underneath so closing it keeps the selection and scroll position.
// Uses renderer globals: state, lp, el, icon, launch, select, toggleFavorite, showModsFor, openCardMenu,
// heroUrls, logoUrls, coverUrls, firstLoading, timeAgo, fmtDuration, fmtSize, cap, hue, SOURCE_LABEL, setPlayButton.
(() => {
  const view = document.getElementById('gameView');
  if (!view) return;
  view.tabIndex = -1;

  const gp = { id: null, token: 0, shots: [], heroIsFallback: false, modsTimer: null };
  const refs = {};
  const game = () => state.games.find((g) => g.id === gp.id);

  // ---------- small helpers ----------
  // button(cls, label, iconName, onClick, tip): icon-only buttons get the tip as their aria-label
  function button(cls, label, iconName, onClick, tip) {
    const b = el('button', `btn ${cls}`);
    b.type = 'button';
    if (iconName) b.append(icon(iconName, 18));
    if (label) b.append(el('span', null, label));
    if (tip) b.dataset.tip = tip;
    if (!label && tip) b.setAttribute('aria-label', tip);
    b.addEventListener('click', onClick);
    return b;
  }
  function fadeImg(src, cls) {
    const i = el('img', `gp-fade ${cls || ''}`);
    i.alt = '';
    i.decoding = 'async';
    i.draggable = false;
    i.onload = () => i.classList.add('loaded');
    i.src = src;
    return i;
  }
  const textOf = (html) => new DOMParser().parseFromString(String(html || ''), 'text/html').body.textContent || '';
  const fmtDate = (ms) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  const httpsUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' ? x : null; } catch { return null; } };
  const STEAM_IMG = (host) =>
    /(^|\.)(steamstatic\.com|steampowered\.com|steamusercontent\.com)$/i.test(host) || /^steam[\w-]*\.akamaihd\.net$/i.test(host);
  const steamImg = (u) => { const x = httpsUrl(u); return x && STEAM_IMG(x.hostname) ? x.href : null; };

  // ---------- HTML sanitizer for Steam's descriptions ----------
  // Parses into an inert document, then rebuilds only allowed elements from scratch:
  // no attributes are copied, so no inline handlers/styles; scripts and embeds are dropped.
  const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'FRAME', 'FRAMESET', 'OBJECT', 'EMBED', 'VIDEO', 'AUDIO', 'SOURCE', 'TRACK', 'FORM',
    'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'SVG', 'MATH', 'LINK', 'META', 'BASE', 'NOSCRIPT', 'TEMPLATE', 'CANVAS', 'HEAD', 'TITLE']);
  const MAP = { P: 'p', DIV: 'div', BR: 'br', UL: 'ul', OL: 'ol', LI: 'li', STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', U: 'u',
    H1: 'h3', H2: 'h3', H3: 'h4', H4: 'h4', H5: 'h4', H6: 'h4', BLOCKQUOTE: 'blockquote', HR: 'hr' };

  function cleanInto(src, out) {
    for (const n of src.childNodes) {
      if (n.nodeType === 3) { out.append(document.createTextNode(n.nodeValue)); continue; }
      if (n.nodeType !== 1) continue;
      const tag = n.tagName.toUpperCase();
      if (DROP.has(tag)) continue;
      if (tag === 'IMG') {
        const u = steamImg(n.getAttribute('src'));
        if (u) { const i = fadeImg(u, 'gp-desc-img'); i.loading = 'lazy'; out.append(i); }
        continue;
      }
      if (tag === 'A') {
        const u = httpsUrl(n.getAttribute('href'));
        if (!u) { cleanInto(n, out); continue; }
        const a = el('a', 'gp-link');
        a.tabIndex = 0;
        a.setAttribute('role', 'link');
        a.dataset.tip = u.href;
        a.addEventListener('click', (e) => { e.preventDefault(); lp.openUrl(u.href); });
        cleanInto(n, a);
        if (a.childNodes.length) out.append(a);
        continue;
      }
      const t = MAP[tag];
      if (!t) { cleanInto(n, out); continue; } // unknown wrappers (span, font): keep their contents
      const e = document.createElement(t);
      if (t !== 'br' && t !== 'hr') cleanInto(n, e);
      out.append(e);
    }
  }
  function sanitize(html) {
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    const box = el('div');
    cleanInto(doc.body, box);
    // tidy: no leading/trailing breaks, at most two in a row, no empty blocks
    box.querySelectorAll('p, div, h3, h4, li').forEach((b) => { if (!b.textContent.trim() && !b.querySelector('img')) b.remove(); });
    let run = 0;
    for (const n of [...box.childNodes]) {
      if (n.nodeName === 'BR') { if (++run > 2) n.remove(); }
      else if (!(n.nodeType === 3 && !n.nodeValue.trim())) run = 0;
    }
    const isBlank = (n) => n && (n.nodeName === 'BR' || (n.nodeType === 3 && !n.nodeValue.trim()));
    while (isBlank(box.firstChild)) box.firstChild.remove();
    while (isBlank(box.lastChild)) box.lastChild.remove();
    return box;
  }

  function newsExcerpt(s) {
    const t = textOf(String(s || '')
      .replace(/\[img[^\]]*\][\s\S]*?\[\/img\]/gi, ' ')
      .replace(/\{STEAM_CLAN_IMAGE\}\S*/g, ' ')
      .replace(/\[\/?[a-z0-9*]+(=[^\]]*)?\]/gi, ' ')
      .replace(/https?:\/\/\S+/g, ' '))
      .replace(/\s+/g, ' ').trim();
    return t.length > 260 ? t.slice(0, 260).replace(/\s+\S*$/, '') + '…' : t;
  }

  // ---------- open / close ----------
  function open(id) {
    const g = state.games.find((x) => x.id === id);
    if (!g) return;
    if (state.selectedId !== id) select(id, true);
    gp.id = id;
    gp.token++;
    gp.shots = [];
    gp.heroIsFallback = false;
    gp.year = '';
    closeLightbox();
    build(g);
    view.hidden = false;
    view.classList.remove('gp-enter');
    void view.offsetWidth;
    view.classList.add('gp-enter');
    view.focus({ preventScroll: true });
    loadDetails(false);
    // the page owns the controller while it's open (see the input section below)
    if (!padRelease) padRelease = UI.padScope('gamepage', {
      confirm: playNow,
      back: close,
      favorite: () => toggleFavorite().then(updateFav),
      up: () => refs.scroll?.scrollBy({ top: -160, behavior: 'smooth' }),
      down: () => refs.scroll?.scrollBy({ top: 160, behavior: 'smooth' }),
    });
  }

  function close() {
    if (view.hidden) return;
    closeLightbox();
    padRelease?.();
    padRelease = null;
    gp.token++;
    clearInterval(gp.modsTimer);
    view.hidden = true;
    view.replaceChildren();
    const card = document.querySelector(`.card[data-id="${CSS.escape(gp.id || '')}"]`);
    if (card) card.scrollIntoView({ block: 'nearest' });
    gp.id = null;
  }

  const isOpen = () => !view.hidden;

  // ---------- page skeleton ----------
  function build(g) {
    const local = g.source !== 'steam';
    const scroll = el('div', 'gp-scroll');
    refs.scroll = scroll;

    const hero = el('header', `gp-hero${local ? ' compact' : ''}`);
    refs.heroBg = el('div', 'gp-hero-bg');
    const shade = el('div', 'gp-hero-shade');
    const back = button('glass gp-back', 'Library', 'arrow-left', close, 'Back to library (Esc)');
    back.dataset.tipPos = 'bottom';

    const content = el('div', 'gp-hero-content');
    refs.brand = el('div', 'gp-brand');
    refs.cover = el('div', 'gp-cover');
    refs.cover.hidden = true;
    if (g.icon && local) {
      const i = el('img', 'gp-icon');
      i.src = g.icon;
      i.alt = '';
      i.onerror = () => i.remove();
      refs.icon = i;
    } else refs.icon = null;
    const titles = el('div', 'gp-titles');
    refs.logo = el('img', 'gp-logo gp-fade');
    refs.logo.alt = g.name;
    refs.logo.hidden = true;
    refs.title = el('h1', 'gp-title', g.name);
    titles.append(refs.logo, refs.title);
    refs.brand.append(refs.cover, titles);
    if (refs.icon && local) titles.prepend(refs.icon);

    const bar = el('div', 'gp-bar');
    refs.play = button('play gp-play', '', null, playNow);
    syncRunning();
    refs.stats = el('dl', 'stat-row gp-stats');
    const actions = el('div', 'gp-actions');
    refs.fav = button('glass icon gp-fav', '', 'star', async () => { await toggleFavorite(); updateFav(); }, 'Add to favorites');
    const folder = button('glass icon', '', 'folder', () => lp.openFolder(gp.id), 'Open install folder');
    folder.disabled = !g.installDir || (g.source === 'custom' && g.missing);
    actions.append(refs.fav, folder);
    if (window.Collections?.openPicker) {
      actions.append(button('glass icon', '', 'collection', () => window.Collections.openPicker(gp.id), 'Add to collection'));
    }
    if (g.source === 'steam') actions.append(button('glass icon', '', 'external-link', () => lp.openSteam(gp.id, 'store'), 'Store page'));
    actions.append(button('glass icon', '', 'more', (e) => { const x = game(); if (x) openCardMenu(x, e); }, 'More'));
    bar.append(refs.play, refs.stats, actions);
    content.append(refs.brand, bar);
    hero.append(refs.heroBg, shade, back, content);

    refs.body = el('div', 'gp-body');
    refs.main = el('div', 'gp-main');
    refs.side = el('aside', 'gp-side');
    refs.activity = el('section', 'gp-section gp-activity');
    refs.localCard = el('section', 'panel gp-panel');
    refs.infoCard = el('section', 'panel gp-panel');
    refs.side.append(refs.infoCard, refs.localCard);
    refs.body.append(refs.main, refs.side);

    scroll.append(hero, refs.body);
    view.replaceChildren(scroll);

    updateFav();
    refreshLocal();
    loadActivity(gp.token);
    loadHeroArt(g, gp.token);

    if (g.source === 'steam') renderLoading();
    else renderLocalOnly();
  }

  function stat(label, value, cls) {
    const d = el('div', `stat${cls ? ` ${cls}` : ''}`);
    d.append(el('dt', null, label), el('dd', null, value));
    return d;
  }
  function renderStats(g) {
    const stats = [];
    if (state.running.has(g.id)) {
      const since = state.runningSince?.get(g.id);
      stats.push(stat('Status', since ? `Playing for ${fmtDuration(Math.max(1, Math.round((Date.now() - since) / 60000)))}` : 'Playing now', 'live'));
    } else stats.push(stat('Last played', g.lastPlayed ? cap(timeAgo(g.lastPlayed)) : 'Never'));
    stats.push(stat('Play time', g.playtime ? fmtDuration(g.playtime) : 'None yet'));
    stats.push(stat('Source', SOURCE_LABEL[g.source] || g.source));
    const size = fmtSize(g.size);
    if (size) stats.push(stat('Size', size));
    if (gp.year) stats.push(stat('Released', gp.year));
    if (g.missing) stats.push(stat('Status', 'File missing', 'danger'));
    refs.stats.replaceChildren(...stats);
  }

  function updateFav() {
    if (!refs.fav) return;
    const on = state.favorites.has(gp.id);
    refs.fav.replaceChildren(icon(on ? 'star-filled' : 'star', 18));
    refs.fav.classList.toggle('on', on);
    refs.fav.dataset.tip = on ? 'Remove from favorites' : 'Add to favorites';
    refs.fav.setAttribute('aria-label', refs.fav.dataset.tip);
    refs.fav.setAttribute('aria-pressed', on);
  }

  // Play mirrors the library hero: disabled "Running" while the game is open, live via lp.onRunning.
  function syncRunning() {
    const g = game();
    if (!g || !refs.play) return;
    setPlayButton(refs.play, state.running.has(g.id), !g.missing);
    if (refs.stats) renderStats(g);
  }
  async function playNow() {
    const g = game();
    if (!g || state.running.has(g.id) || g.missing) return;
    await launch(g.id);
    refreshLocal();
  }

  // ---------- hero art ----------
  function setHeroImage(src, mode) {
    const img = fadeImg(src, `gp-hero-img ${mode || ''}`);
    const old = [...refs.heroBg.children];
    img.addEventListener('load', () => setTimeout(() => old.forEach((o) => o.remove()), 500), { once: true });
    refs.heroBg.append(img);
  }
  async function loadHeroArt(g, token) {
    const [heroUrl, logoUrl] = await Promise.all([firstLoading(heroUrls(g)), firstLoading(logoUrls(g))]);
    if (token !== gp.token) return;
    if (logoUrl) {
      refs.logo.onload = () => refs.logo.classList.add('loaded');
      refs.logo.src = logoUrl;
      refs.logo.hidden = false;
      refs.title.classList.add('sr-only');
    }
    if (heroUrl) return setHeroImage(heroUrl);
    gp.heroIsFallback = true;
    if (gp.shots.length) return setHeroImage(gp.shots[0].full, 'dim');
    const cover = await firstLoading(coverUrls(g));
    if (token !== gp.token) return;
    if (cover) {
      setHeroImage(cover, 'blurred');
      // without wide art, show the cover itself in front of its own blur
      if (g.source !== 'steam') {
        const img = fadeImg(cover);
        img.addEventListener('load', () => refs.cover.classList.toggle('wide', img.naturalWidth > img.naturalHeight), { once: true });
        refs.cover.replaceChildren(img);
        refs.cover.hidden = false;
        refs.icon?.remove();
      }
    } else {
      const h = hue(g.name);
      refs.heroBg.style.background = `radial-gradient(circle at 25% 15%, hsl(${h} 45% 26%), transparent 60%), linear-gradient(120deg, hsl(${h} 50% 18%), hsl(${(h + 60) % 360} 45% 8%))`;
    }
  }

  // ---------- local info card ----------
  function row(label, value) {
    const r = el('div', 'gp-row');
    r.append(el('dt', null, label));
    const dd = el('dd');
    if (value instanceof Node) dd.append(value); else dd.textContent = value;
    r.append(dd);
    return r;
  }
  function linkBtn(text, onClick, title) {
    const b = el('button', 'gp-linkbtn', text);
    b.type = 'button';
    if (title) b.dataset.tip = title;
    b.addEventListener('click', onClick);
    return b;
  }

  function refreshLocal() {
    const g = game();
    if (!g || !refs.localCard) return;
    renderStats(g);
    const dl = el('dl', 'gp-dl');
    dl.append(row('Source', g.source === 'custom' ? 'Added manually' : SOURCE_LABEL[g.source] || g.source));
    const size = fmtSize(g.size);
    if (size) dl.append(row('Size', size));
    if (g.installDir) {
      const b = linkBtn('', () => lp.openFolder(g.id), 'Open install folder');
      b.classList.add('gp-path');
      // allow line breaks only after path separators
      g.installDir.split(/(?<=[\\/])/).forEach((part, i) => { if (i) b.append(el('wbr')); b.append(part); });
      b.disabled = g.source === 'custom' && g.missing;
      dl.append(row('Install folder', b));
    }

    clearInterval(gp.modsTimer);
    if (!state.mods) {
      dl.append(row('Mods', 'Checking…'));
      const token = gp.token;
      gp.modsTimer = setInterval(() => { if (token !== gp.token) clearInterval(gp.modsTimer); else if (state.mods) refreshLocal(); }, 1000);
    } else {
      const mods = state.mods.filter((m) => m.gameId === g.id);
      const installed = mods.filter((m) => m.installedVersion).length;
      const text = mods.length
        ? `${mods.length} available${installed ? ` · ${installed} installed` : ''}`
        : 'None available';
      const wrap = el('div', 'gp-mods');
      wrap.append(el('span', null, text), linkBtn(mods.length ? 'Manage mods' : 'Browse mods', () => { close(); showModsFor(g.id); }));
      dl.append(row('Mods', wrap));
    }
    refs.localCard.replaceChildren(el('h2', 'gp-panel-title', 'On this PC'), dl);
  }

  // ---------- play activity ----------
  const DAY = 86400000;
  async function loadActivity(token) {
    renderActivity(null);
    let sessions = [];
    try {
      const r = await lp.getActivity?.(Date.now() - 365 * DAY);
      sessions = ((r && r.sessions) || []).filter((x) => x[0] === gp.id);
    } catch { sessions = []; }
    if (token !== gp.token) return;
    renderActivity(sessions);
  }
  function renderActivity(sessions) {
    const g = game();
    const sec = refs.activity;
    if (!g || !sec) return;
    const head = el('h2', 'section-title', 'Activity');
    const box = el('div', 'panel gp-act');
    const tiles = el('dl', 'gp-act-stats');
    const tile = (label, value, sub) => {
      const d = el('div', 'gp-act-stat');
      d.append(el('dt', null, label), el('dd', null, value));
      if (sub) d.append(el('div', 'gp-act-sub', sub));
      return d;
    };
    const list = sessions || [];
    const mins = (s) => Math.max(0, (s[2] - s[1]) / 60000);
    const recent = list.filter((s) => s[2] >= Date.now() - 14 * DAY).reduce((t, s) => t + mins(s), 0);
    const longest = list.reduce((m, s) => Math.max(m, mins(s)), 0);
    tiles.append(
      tile('Play time', g.playtime ? fmtDuration(g.playtime) : 'None', null),
      tile('Last played', g.lastPlayed ? cap(timeAgo(g.lastPlayed)) : 'Never', g.lastPlayed ? fmtDate(g.lastPlayed) : null),
      tile('Past two weeks', sessions ? (recent >= 1 ? fmtDuration(Math.round(recent)) : 'Not played') : '…'),
      tile('Sessions', sessions ? String(list.length) : '…', longest >= 1 ? `Past year · longest ${fmtDuration(Math.round(longest))}` : 'Past year'),
    );
    box.append(tiles);
    sec.replaceChildren(head, box);
  }

  // ---------- store sections ----------
  function sk(cls, w) { const d = el('div', `shimmer sk ${cls}`); if (w) d.style.width = w; return d; }
  function renderLoading() {
    refs.body.classList.remove('local-only');
    const about = el('section', 'gp-section');
    about.append(sk('sk-h'), sk('sk-line', '92%'), sk('sk-line', '86%'), sk('sk-line', '64%'), sk('sk-line', '78%'));
    const shots = el('section', 'gp-section');
    const grid = el('div', 'gp-shots');
    for (let i = 0; i < 3; i++) grid.append(sk('sk-shot'));
    shots.append(sk('sk-h'), grid);
    refs.main.replaceChildren(about, shots, refs.activity);
    refs.infoCard.hidden = false;
    refs.infoCard.replaceChildren(sk('sk-h'), ...[70, 55, 80, 60, 45].map((w) => sk('sk-line', w + '%')));
  }

  function renderError(msg) {
    const box = el('div', 'gp-error');
    box.classList.add('panel');
    box.append(el('h3', null, 'Couldn’t load store info'), el('p', null, msg || 'Check your connection and try again.'));
    box.append(button('secondary', 'Try again', 'refresh', () => { renderLoading(); loadDetails(true); }));
    refs.main.replaceChildren(box, refs.activity);
    refs.infoCard.hidden = true;
  }

  function renderLocalOnly() {
    refs.body.classList.add('local-only');
    refs.main.replaceChildren(refs.activity);
    refs.infoCard.hidden = true;
  }

  async function loadDetails(force) {
    const token = gp.token;
    const g = game();
    if (!g || g.source !== 'steam') return;
    let r;
    try { r = await lp.getGameDetails(g.id, force); } catch (e) { r = { ok: false, error: String(e.message || e) }; }
    if (token !== gp.token) return;
    if (!r || !r.ok) return renderError(r && r.error);
    renderDetails(r);
  }

  function renderDetails(r) {
    const s = r.store;
    const sections = [];
    if (r.stale) {
      const note = el('div', 'gp-note');
      note.append(icon('alert', 16), el('span', null, `Offline. Showing info saved ${timeAgo(r.savedAt) || 'earlier'}.${r.staleReason ? ` ${r.staleReason}` : ''}`));
      note.append(linkBtn('Try again', () => loadDetails(true)));
      sections.push(note);
    }
    if (s) {
      const about = aboutSection(s);
      if (about) sections.push(about);
      gp.shots = s.screenshots.filter((x) => steamImg(x.thumb) && steamImg(x.full));
      if (gp.shots.length) sections.push(shotsSection());
      if (gp.heroIsFallback && gp.shots.length) setHeroImage(gp.shots[0].full, 'dim');
      const year = s.release && s.release.date.match(/\b(19|20)\d\d\b/);
      gp.year = year ? year[0] : '';
      renderStats(game());
    }
    sections.push(refs.activity);
    if (r.news && r.news.length) sections.push(newsSection(r.news));

    if (s) renderInfo(s); else refs.infoCard.hidden = true;
    const hasMain = sections.some((x) => !x.classList.contains('gp-note') && x !== refs.activity);
    refs.body.classList.toggle('local-only', !hasMain);
    refs.main.replaceChildren(...sections);
    requestAnimationFrame(fitAbout);
  }

  function sectionWrap(title, extra) {
    const sec = el('section', 'gp-section');
    const h = el('h2', 'section-title', title);
    if (extra) h.append(el('small', null, extra));
    sec.append(h);
    return sec;
  }

  function aboutSection(s) {
    const short = textOf(s.short).trim();
    const long = s.about ? sanitize(s.about) : null;
    const hasLong = long && long.textContent.trim().length > 0;
    if (!short && !hasLong) return null;
    const sec = sectionWrap('About');
    if (short) sec.append(el('p', 'gp-lead', short));
    if (hasLong) {
      long.className = 'gp-long collapsed';
      const more = el('button', 'gp-more', 'Read more');
      more.type = 'button';
      more.addEventListener('click', () => {
        const collapsed = long.classList.toggle('collapsed');
        more.textContent = collapsed ? 'Read more' : 'Show less';
        if (collapsed) sec.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
      refs.long = long;
      refs.more = more;
      sec.append(long, more);
    } else refs.long = refs.more = null;
    return sec;
  }
  // Don't offer "Read more" when the description already fits.
  function fitAbout() {
    const { long, more } = refs;
    if (!long || !more || !long.isConnected) return;
    if (long.scrollHeight <= long.clientHeight + 24) { long.classList.remove('collapsed'); more.hidden = true; }
  }

  const SHOT_LIMIT = 6;
  function shotsSection() {
    const sec = sectionWrap('Screenshots', String(gp.shots.length));
    const grid = el('div', 'gp-shots');
    gp.shots.slice(0, SHOT_LIMIT).forEach((s, i) => {
      const b = el('button', 'gp-shot');
      b.type = 'button';
      b.setAttribute('aria-label', `Screenshot ${i + 1} of ${gp.shots.length}`);
      const img = fadeImg(s.thumb);
      img.loading = 'lazy';
      b.append(img);
      const extra = gp.shots.length - SHOT_LIMIT;
      if (i === SHOT_LIMIT - 1 && extra > 0) b.append(el('span', 'gp-shot-more', `+${extra}`));
      b.addEventListener('click', () => openLightbox(i));
      grid.append(b);
    });
    sec.append(grid);
    return sec;
  }

  function newsSection(items) {
    const sec = sectionWrap('News');
    const list = el('div', 'gp-news');
    for (const n of items) {
      const url = httpsUrl(n.url);
      const item = el(url ? 'button' : 'div', 'gp-news-item');
      if (url) {
        item.type = 'button';
        item.dataset.tip = 'Open in your browser';
        item.addEventListener('click', () => lp.openUrl(url.href));
      }
      const meta = el('div', 'gp-news-meta', [n.date ? fmtDate(n.date) : '', n.feed].filter(Boolean).join(' · '));
      item.append(meta, el('h3', null, textOf(n.title).trim() || 'Untitled'));
      const ex = newsExcerpt(n.contents);
      if (ex) item.append(el('p', null, ex));
      list.append(item);
    }
    sec.append(list);
    return sec;
  }

  const CONTROLLER = { full: 'Full controller support', partial: 'Partial controller support' };
  const FEATURE_ORDER = ['Single-player', 'Online PvP', 'Online Co-op', 'Multi-player', 'Co-op', 'Shared/Split Screen', 'Steam Workshop',
    'Steam Achievements', 'Steam Cloud', 'Remote Play Together', 'Steam Trading Cards', 'In-App Purchases', 'VR Support'];

  function renderInfo(s) {
    const dl = el('dl', 'gp-dl');
    if (s.developers.length) dl.append(row(s.developers.length > 1 ? 'Developers' : 'Developer', s.developers.join(', ')));
    if (s.publishers.length) dl.append(row(s.publishers.length > 1 ? 'Publishers' : 'Publisher', s.publishers.join(', ')));
    if (s.release && (s.release.date || s.release.soon)) dl.append(row('Release date', s.release.date || 'Coming soon'));
    if (s.metacritic) {
      const sc = s.metacritic.score;
      const badge = el('span', `badge gp-mc ${sc >= 75 ? 'good' : sc >= 50 ? 'mixed' : 'bad'}`, String(sc));
      const wrap = el('div', 'gp-mc-wrap');
      wrap.append(badge);
      const u = httpsUrl(s.metacritic.url);
      if (u) wrap.append(linkBtn('metacritic.com', () => lp.openUrl(u.href)));
      dl.append(row('Metacritic', wrap));
    }
    dl.append(row('Controller', CONTROLLER[s.controller] || 'Not listed'));
    if (s.genres.length) dl.append(row('Genres', s.genres.join(', ')));
    const feats = s.categories
      .filter((c) => FEATURE_ORDER.some((f) => c.toLowerCase().includes(f.toLowerCase())))
      .sort((a, b) => FEATURE_ORDER.findIndex((f) => a.includes(f)) - FEATURE_ORDER.findIndex((f) => b.includes(f)))
      .slice(0, 8);
    if (feats.length) dl.append(row('Features', el('span', 'gp-quiet', feats.join(', '))));
    const site = httpsUrl(s.website);
    if (site) dl.append(row('Website', linkBtn(site.hostname.replace(/^www\./, ''), () => lp.openUrl(site.href), site.href)));
    refs.infoCard.hidden = false;
    refs.infoCard.replaceChildren(el('h2', 'gp-panel-title', 'Details'), dl);
  }

  // ---------- lightbox ----------
  let lb = null;
  function openLightbox(i) {
    if (!gp.shots.length) return;
    if (!lb) {
      lb = { root: el('div', 'gp-lightbox') };
      lb.root.setAttribute('role', 'dialog');
      lb.root.setAttribute('aria-label', 'Screenshot viewer');
      lb.stage = el('div', 'gp-lb-stage');
      lb.prev = button('gp-lb-nav prev', '', 'chevron-left', (e) => { e.stopPropagation(); stepLightbox(-1); }, 'Previous (←)');
      lb.next = button('gp-lb-nav next', '', 'chevron-right', (e) => { e.stopPropagation(); stepLightbox(1); }, 'Next (→)');
      lb.close = button('gp-lb-close', '', 'x', (e) => { e.stopPropagation(); closeLightbox(); }, 'Close (Esc)');
      lb.root.setAttribute('aria-modal', 'true');
      lb.count = el('div', 'gp-lb-count');
      lb.root.append(lb.stage, lb.prev, lb.next, lb.close, lb.count);
      lb.root.addEventListener('click', (e) => { if (e.target === lb.root || e.target === lb.stage) closeLightbox(); });
    }
    if (!lb.root.isConnected) document.body.append(lb.root);
    lb.root.hidden = false;
    showShot(i);
    lb.close.focus({ preventScroll: true });
    if (!lbRelease) lbRelease = UI.padScope('lightbox', { left: () => stepLightbox(-1), right: () => stepLightbox(1), back: closeLightbox });
  }
  function showShot(i) {
    const n = gp.shots.length;
    lb.index = (i + n) % n;
    const img = fadeImg(gp.shots[lb.index].full, 'gp-lb-img');
    const old = [...lb.stage.children];
    img.addEventListener('load', () => old.forEach((o) => o.remove()), { once: true });
    img.addEventListener('error', () => old.forEach((o) => o.remove()), { once: true });
    lb.stage.append(img);
    lb.count.textContent = `${lb.index + 1} / ${n}`;
    lb.prev.hidden = lb.next.hidden = n < 2;
    for (const d of [1, -1]) new Image().src = gp.shots[(lb.index + d + n) % n].full; // preload neighbours
  }
  function stepLightbox(d) { if (lbOpen()) showShot(lb.index + d); }
  function closeLightbox() {
    if (lb) { lb.root.hidden = true; lb.stage.replaceChildren(); }
    lbRelease?.();
    lbRelease = null;
  }
  const lbOpen = () => !!(lb && !lb.root.hidden && lb.root.isConnected);

  // ---------- entry points into the page ----------
  // The library hero's Details button is wired in renderer.js.
  for (const id of ['heroTitle', 'heroLogo']) {
    const t = document.getElementById(id);
    if (!t) continue;
    t.classList.add('gp-hero-link');
    t.dataset.tip = 'Game details';
    t.addEventListener('click', () => state.selectedId && open(state.selectedId));
  }

  // Sidebar navigation leaves the page.
  document.addEventListener('click', (e) => { if (isOpen() && e.target.closest?.('.nav-item')) close(); }, true);

  // ---------- input ----------
  // The page and the lightbox each push a gamepad context (UI.padScope) while open. Keys are only
  // handled when that context is on top, so a menu, dialog or couch mode above them keeps its input.
  let padRelease = null, lbRelease = null;
  const typingIn = (a) => a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable);

  // Capture phase so we run before renderer.js' library shortcuts.
  window.addEventListener('keydown', (e) => {
    if (lbOpen()) {
      if (lbRelease && !lbRelease.owns()) return;
      e.stopImmediatePropagation();
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepLightbox(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepLightbox(1); }
      else if (e.key === 'Escape' || e.key === 'Backspace') { e.preventDefault(); closeLightbox(); }
      else if (e.key === 'Tab') { e.preventDefault(); lb.close.focus(); }
      return;
    }
    const active = document.activeElement;
    if (isOpen()) {
      if (padRelease && !padRelease.owns()) return;
      // Global shortcuts (command palette, keyboard help) pass through to palette.js.
      const palette = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k';
      if (palette || (e.key === '?' && !typingIn(active))) return;
      e.stopImmediatePropagation();
      if (typingIn(active)) return;
      const onControl = active && active !== view && active.closest?.('button, a, [role="link"]');
      const sc = refs.scroll;
      if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'BrowserBack') { e.preventDefault(); close(); }
      else if (e.key === 'Enter' && !onControl) { e.preventDefault(); playNow(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sc.scrollBy({ top: e.key === 'ArrowDown' ? 120 : -120, behavior: 'smooth' }); }
      else if (e.key === 'PageDown' || e.key === 'PageUp' || (e.key === ' ' && !onControl)) {
        e.preventDefault();
        sc.scrollBy({ top: (e.key === 'PageUp' || e.shiftKey ? -1 : 1) * sc.clientHeight * 0.8, behavior: 'smooth' });
      }
      else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); sc.scrollTo({ top: e.key === 'Home' ? 0 : sc.scrollHeight, behavior: 'smooth' }); }
    }
  }, true);

  // Mouse "back" button.
  window.addEventListener('mouseup', (e) => {
    if (e.button !== 3) return;
    if (lbOpen()) { e.preventDefault(); closeLightbox(); }
    else if (isOpen() && (!padRelease || padRelease.owns())) { e.preventDefault(); close(); }
  });

  window.gamePage = { open, close, isOpen, syncRunning };
})();
