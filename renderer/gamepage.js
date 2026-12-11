// Game details page. Opens over the library (#gameView) for one game; the library stays
// rendered underneath so closing it keeps the selection and scroll position.
// Uses globals from renderer.js: state, lp, el, launch, select, toggleFavorite, showModsFor,
// heroUrls, logoUrls, coverUrls, firstLoading, timeAgo, fmtSize, hue, SOURCE_LABEL.
(() => {
  const view = document.getElementById('gameView');
  if (!view) return;
  view.tabIndex = -1;

  const gp = { id: null, token: 0, shots: [], heroIsFallback: false, modsTimer: null };
  const refs = {};
  const game = () => state.games.find((g) => g.id === gp.id);

  // ---------- small helpers ----------
  function ico(name, fallback) {
    const s = el('span', 'gp-ico');
    try {
      const r = window.icon?.(name);
      if (r instanceof Node) { s.append(r); return s; }
      if (typeof r === 'string' && r.trim()) { s.innerHTML = r; return s; } // our own design-system SVG
    } catch {}
    if (!fallback) return null;
    s.textContent = fallback;
    return s;
  }
  function button(cls, label, iconName, fallback, onClick) {
    const b = el('button', `btn ${cls}`);
    b.type = 'button';
    const i = ico(iconName, fallback);
    if (i) b.append(i);
    if (label) b.append(el('span', null, label));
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
        a.title = u.href;
        a.addEventListener('click', (e) => { e.preventDefault(); lp.openUrl(u.href); });
        cleanInto(n, a);
        if (a.childNodes.length) out.append(a);
        continue;
      }
      const t = MAP[tag];
      if (!t) { cleanInto(n, out); continue; } // unknown wrapper (span, font, ...): keep its contents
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
  }

  function close() {
    if (view.hidden) return;
    closeLightbox();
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
    const scroll = el('div', 'gp-scroll');
    refs.scroll = scroll;

    // hero
    const hero = el('header', `gp-hero${g.source === 'steam' ? '' : ' compact'}`);
    refs.heroBg = el('div', 'gp-hero-bg');
    const shade = el('div', 'gp-hero-shade');
    const back = button('gp-back', 'Library', 'arrow-left', '‹', close);
    back.title = 'Back to library (Esc)';

    const content = el('div', 'gp-hero-content');
    refs.brand = el('div', 'gp-brand');
    if (g.icon && g.source !== 'steam') {
      const i = el('img', 'gp-icon');
      i.src = g.icon;
      i.alt = '';
      refs.brand.append(i);
    }
    refs.logo = el('img', 'gp-logo gp-fade');
    refs.logo.alt = g.name;
    refs.logo.hidden = true;
    refs.title = el('h1', 'gp-title', g.name);
    refs.brand.append(refs.logo, refs.title);

    refs.meta = el('div', 'gp-meta');
    const actions = el('div', 'gp-actions');
    const play = button('play gp-play', 'Play', 'play', '▶︎', async () => { await launch(gp.id); refreshLocal(); });
    play.disabled = !!g.missing;
    refs.fav = button('icon gp-fav', '', null, null, async () => { await toggleFavorite(); updateFav(); });
    const folder = button('icon', '', 'folder', '', () => lp.openFolder(gp.id));
    if (!folder.querySelector('.gp-ico')) { folder.classList.replace('icon', 'glass'); folder.append(el('span', null, 'Open folder')); }
    folder.title = 'Open install folder';
    folder.disabled = !g.installDir || (g.source === 'custom' && g.missing);
    actions.append(play, refs.fav, folder);
    if (g.source === 'steam') {
      const store = button('glass', 'Steam page', 'external', '', () => lp.openSteam(gp.id, 'store'));
      store.title = 'Open the store page in Steam';
      actions.append(store);
    }
    content.append(refs.brand, refs.meta, actions);
    hero.append(refs.heroBg, shade, back, content);

    // body
    refs.body = el('div', 'gp-body');
    refs.main = el('div', 'gp-main');
    refs.side = el('aside', 'gp-side');
    refs.localCard = el('section', 'gp-card');
    refs.infoCard = el('section', 'gp-card');
    refs.side.append(refs.infoCard, refs.localCard);
    refs.body.append(refs.main, refs.side);

    scroll.append(hero, refs.body);
    view.replaceChildren(scroll);

    updateFav();
    refreshLocal();
    loadHeroArt(g, gp.token);

    if (g.source === 'steam') renderLoading();
    else renderLocalOnly();
  }

  function renderMeta(g) {
    const pills = [el('span', `pill ${g.source}`, SOURCE_LABEL[g.source] || g.source)];
    const played = timeAgo(g.lastPlayed);
    pills.push(el('span', null, played ? `Last played ${played}` : 'Never played'));
    const size = fmtSize(g.size);
    if (size) pills.push(el('span', null, `· ${size}`));
    if (gp.year) pills.push(el('span', null, `· Released ${gp.year}`));
    if (g.missing) pills.push(el('span', 'pill warn', 'File missing'));
    refs.meta.replaceChildren(...pills);
  }

  function updateFav() {
    if (!refs.fav) return;
    const on = state.favorites.has(gp.id);
    refs.fav.replaceChildren(ico(on ? 'star-filled' : 'star', on ? '★' : '☆'));
    refs.fav.classList.toggle('on', on);
    refs.fav.title = on ? 'Remove from favorites' : 'Add to favorites';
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
    if (cover) setHeroImage(cover, 'blurred');
    else {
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
    if (title) b.title = title;
    b.addEventListener('click', onClick);
    return b;
  }

  function refreshLocal() {
    const g = game();
    if (!g || !refs.localCard) return;
    renderMeta(g);
    const dl = el('dl', 'gp-dl');
    dl.append(row('Library', g.source === 'custom' ? 'Added manually' : SOURCE_LABEL[g.source] || g.source));
    const size = fmtSize(g.size);
    if (size) dl.append(row('Size on disk', size));
    if (g.installDir) {
      const b = linkBtn('', () => lp.openFolder(g.id), 'Open folder');
      b.classList.add('gp-path');
      // allow line breaks only after path separators
      g.installDir.split(/(?<=[\\/])/).forEach((part, i) => { if (i) b.append(el('wbr')); b.append(part); });
      b.disabled = g.source === 'custom' && g.missing;
      dl.append(row('Install folder', b));
    }
    dl.append(row('Last played', g.lastPlayed ? `${timeAgo(g.lastPlayed)} · ${fmtDate(g.lastPlayed)}` : 'Never'));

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
        : 'None available yet';
      const wrap = el('div', 'gp-mods');
      wrap.append(el('span', null, text), linkBtn(mods.length ? 'Manage mods' : 'Browse mods', () => { close(); showModsFor(g.id); }));
      dl.append(row('Mods', wrap));
    }
    refs.localCard.replaceChildren(el('h2', null, 'On this PC'), dl);
  }

  // ---------- store sections ----------
  function sk(cls, w) { const d = el('div', `sk ${cls}`); if (w) d.style.width = w; return d; }
  function renderLoading() {
    refs.body.classList.remove('local-only');
    const about = el('section', 'gp-section');
    about.append(sk('sk-h'), sk('sk-line', '92%'), sk('sk-line', '86%'), sk('sk-line', '64%'), sk('sk-line', '78%'));
    const shots = el('section', 'gp-section');
    const grid = el('div', 'gp-shots');
    for (let i = 0; i < 3; i++) grid.append(sk('sk-shot'));
    shots.append(sk('sk-h'), grid);
    refs.main.replaceChildren(about, shots);
    refs.infoCard.hidden = false;
    refs.infoCard.replaceChildren(sk('sk-h'), ...[70, 55, 80, 60, 45].map((w) => sk('sk-line', w + '%')));
  }

  function renderError(msg) {
    const box = el('div', 'gp-error');
    box.append(el('h3', null, 'Couldn’t load store info'), el('p', null, msg || 'Something went wrong.'));
    box.append(button('ghost', 'Try again', 'refresh', '', () => { renderLoading(); loadDetails(true); }));
    refs.main.replaceChildren(box);
    refs.infoCard.hidden = true;
  }

  function renderLocalOnly() {
    refs.body.classList.add('local-only');
    refs.main.replaceChildren();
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
      const note = el('div', 'gp-note', `Showing info saved ${timeAgo(r.savedAt) || 'earlier'}. ${r.staleReason || ''}`.trim());
      note.append(linkBtn('Retry', () => loadDetails(true)));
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
      renderMeta(game());
    }
    if (r.news && r.news.length) sections.push(newsSection(r.news));

    if (s) renderInfo(s); else refs.infoCard.hidden = true;
    const hasMain = sections.some((x) => !x.classList.contains('gp-note'));
    refs.body.classList.toggle('local-only', !hasMain);
    refs.main.replaceChildren(...sections);
    requestAnimationFrame(fitAbout);
  }

  function sectionWrap(title, extra) {
    const sec = el('section', 'gp-section');
    const h = el('h2', null, title);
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
      b.title = 'View screenshot';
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
    const sec = sectionWrap('Latest news');
    const list = el('div', 'gp-news');
    for (const n of items) {
      const url = httpsUrl(n.url);
      const item = el(url ? 'button' : 'div', 'gp-news-item');
      if (url) {
        item.type = 'button';
        item.title = 'Open in browser';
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

  function chips(list, cls) {
    const w = el('div', `gp-chips ${cls || ''}`);
    for (const t of list) w.append(el('span', null, t));
    return w;
  }

  function renderInfo(s) {
    const dl = el('dl', 'gp-dl');
    if (s.developers.length) dl.append(row(s.developers.length > 1 ? 'Developers' : 'Developer', s.developers.join(', ')));
    if (s.publishers.length) dl.append(row(s.publishers.length > 1 ? 'Publishers' : 'Publisher', s.publishers.join(', ')));
    if (s.release && (s.release.date || s.release.soon)) dl.append(row('Release date', s.release.date || 'Coming soon'));
    if (s.metacritic) {
      const sc = s.metacritic.score;
      const badge = el('span', `gp-mc ${sc >= 75 ? 'good' : sc >= 50 ? 'mixed' : 'bad'}`, String(sc));
      const wrap = el('div', 'gp-mc-wrap');
      wrap.append(badge);
      const u = httpsUrl(s.metacritic.url);
      if (u) wrap.append(linkBtn('metacritic.com', () => lp.openUrl(u.href)));
      dl.append(row('Metacritic', wrap));
    }
    dl.append(row('Controller', CONTROLLER[s.controller] || 'Not listed'));
    if (s.genres.length) dl.append(row('Genres', chips(s.genres)));
    const feats = s.categories
      .filter((c) => FEATURE_ORDER.some((f) => c.toLowerCase().includes(f.toLowerCase())))
      .sort((a, b) => FEATURE_ORDER.findIndex((f) => a.includes(f)) - FEATURE_ORDER.findIndex((f) => b.includes(f)))
      .slice(0, 8);
    if (feats.length) dl.append(row('Features', chips(feats, 'quiet')));
    const site = httpsUrl(s.website);
    if (site) dl.append(row('Website', linkBtn(site.hostname.replace(/^www\./, ''), () => lp.openUrl(site.href), site.href)));
    refs.infoCard.hidden = false;
    refs.infoCard.replaceChildren(el('h2', null, 'Game info'), dl);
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
      lb.prev = button('gp-lb-nav prev', '', 'chevron-left', '‹', (e) => { e.stopPropagation(); stepLightbox(-1); });
      lb.next = button('gp-lb-nav next', '', 'chevron-right', '›', (e) => { e.stopPropagation(); stepLightbox(1); });
      lb.close = button('gp-lb-close', '', 'close', '✕︎', (e) => { e.stopPropagation(); closeLightbox(); });
      lb.prev.title = 'Previous (←)';
      lb.next.title = 'Next (→)';
      lb.close.title = 'Close (Esc)';
      lb.count = el('div', 'gp-lb-count');
      lb.root.append(lb.stage, lb.prev, lb.next, lb.close, lb.count);
      lb.root.addEventListener('click', (e) => { if (e.target === lb.root || e.target === lb.stage) closeLightbox(); });
    }
    if (!lb.root.isConnected) document.body.append(lb.root);
    lb.root.hidden = false;
    showShot(i);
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
  function closeLightbox() { if (lb) { lb.root.hidden = true; lb.stage.replaceChildren(); } }
  const lbOpen = () => !!(lb && !lb.root.hidden && lb.root.isConnected);

  // ---------- entry points into the page ----------
  function injectDetailsButton() {
    const play = document.getElementById('playBtn');
    if (!play || document.getElementById('detailsBtn')) return;
    const b = button('glass gp-details-btn', 'Details', 'info', '', () => state.selectedId && open(state.selectedId));
    b.id = 'detailsBtn';
    b.title = 'Game details (Space)';
    play.after(b);
    const sync = () => { b.disabled = play.disabled; };
    new MutationObserver(sync).observe(play, { attributes: true, attributeFilter: ['disabled'] });
    sync();
  }
  injectDetailsButton();
  for (const id of ['heroTitle', 'heroLogo']) {
    const t = document.getElementById(id);
    if (!t) continue;
    t.classList.add('gp-hero-link');
    t.title = 'Game details';
    t.addEventListener('click', () => state.selectedId && open(state.selectedId));
  }

  // Sidebar navigation leaves the page.
  document.addEventListener('click', (e) => { if (isOpen() && e.target.closest?.('.nav-item')) close(); }, true);

  const typingIn = (a) => a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable);
  const dialogOpen = () => {
    const m = document.getElementById('modalBack');
    return (m && !m.hidden) || !!document.querySelector('dialog[open]');
  };

  // Capture phase so we run before renderer.js' library shortcuts.
  window.addEventListener('keydown', (e) => {
    if (lbOpen()) {
      e.stopImmediatePropagation();
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepLightbox(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepLightbox(1); }
      else if (e.key === 'Escape' || e.key === 'Backspace') { e.preventDefault(); closeLightbox(); }
      return;
    }
    const active = document.activeElement;
    if (isOpen()) {
      if (dialogOpen()) return;
      e.stopImmediatePropagation();
      if (typingIn(active)) return;
      const onControl = active && active !== view && active.closest?.('button, a, [role="link"]');
      const sc = refs.scroll;
      if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'BrowserBack') { e.preventDefault(); close(); }
      else if (e.key === 'Enter' && !onControl) { e.preventDefault(); launch(gp.id).then(refreshLocal); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sc.scrollBy({ top: e.key === 'ArrowDown' ? 120 : -120, behavior: 'smooth' }); }
      else if (e.key === 'PageDown' || e.key === 'PageUp' || (e.key === ' ' && !onControl)) {
        e.preventDefault();
        sc.scrollBy({ top: (e.key === 'PageUp' || e.shiftKey ? -1 : 1) * sc.clientHeight * 0.8, behavior: 'smooth' });
      }
      else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); sc.scrollTo({ top: e.key === 'Home' ? 0 : sc.scrollHeight, behavior: 'smooth' }); }
      return;
    }
    // library: Space opens details for the selected game
    if (e.key === ' ' && !e.ctrlKey && !e.altKey && !e.metaKey && !dialogOpen() && state.filter !== 'mods' && state.selectedId) {
      if (typingIn(active) || (active && active !== document.body && !active.classList?.contains('card'))) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      open(state.selectedId);
    }
  }, true);

  // Mouse "back" button.
  window.addEventListener('mouseup', (e) => {
    if (e.button !== 3) return;
    if (lbOpen()) { e.preventDefault(); closeLightbox(); }
    else if (isOpen()) { e.preventDefault(); close(); }
  });

  // Controller: X opens details from the library; on the page A plays, B goes back,
  // Y favorites, up/down scroll; in the lightbox left/right browse and B closes.
  // (renderer.js skips its own polling while the page is open.)
  const held = {};
  function pollPad() {
    const pad = [...(navigator.getGamepads?.() || [])].find(Boolean);
    if (pad && document.hasFocus() && !dialogOpen()) {
      const ay = pad.axes[1] || 0, ax = pad.axes[0] || 0;
      const b = (i) => !!pad.buttons[i]?.pressed;
      const input = { a: b(0), b: b(1), x: b(2), y: b(3), up: b(12) || ay < -0.5, down: b(13) || ay > 0.5, left: b(14) || ax < -0.5, right: b(15) || ax > 0.5 };
      const pressed = (k) => input[k] && !held[k];
      if (lbOpen()) {
        if (pressed('left')) stepLightbox(-1);
        if (pressed('right')) stepLightbox(1);
        if (pressed('b')) closeLightbox();
      } else if (isOpen()) {
        if (pressed('b')) close();
        else if (pressed('a')) launch(gp.id).then(refreshLocal);
        else if (pressed('y')) toggleFavorite().then(updateFav);
        if (input.up || input.down) refs.scroll?.scrollBy({ top: input.down ? 14 : -14 });
      } else if (pressed('x') && state.filter !== 'mods' && state.selectedId) {
        open(state.selectedId);
      }
      Object.assign(held, input);
    }
    requestAnimationFrame(pollPad);
  }
  requestAnimationFrame(pollPad);

  window.gamePage = { open, close, isOpen };
})();
