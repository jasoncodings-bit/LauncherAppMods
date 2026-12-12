// Value section of the Stats view: what each game cost against how long it has been played.
// Prices live in data.prices (lib/prices.js). Missing prices for played Steam games are filled in
// the background from the Steam store of the system's country; everything is shown in one display
// currency, and prices in other currencies are converted with daily ECB rates.
// stats.js calls render() on every rebuild; this module keeps the last host and redraws it on its
// own when prices, rates or a fill change.
(function () {
  const PAGE = 25;
  const CHUNK = 20;
  const RATINGS = [
    { max: 0.25, label: 'Excellent', cls: 'success' },
    { max: 1, label: 'Good', cls: 'accent' },
    { max: 3, label: 'Fair', cls: 'warning' },
    { max: Infinity, label: 'Poor', cls: 'danger' },
  ];

  let prices = null;
  let region = null; // { country, countryName, currency }
  let rates = null; // lp.prices.rates() result, once asked for
  let ratesAsked = false;
  let loading = null;
  let loadError = null;
  let host = null;
  let ctx = null;
  let sortKey = 'cph';
  let sortDir = 1;
  let showAll = false;
  let editing = null;
  let fill = null; // { done, total, auto, cancel } while fetching from Steam
  let fillNote = '';
  let currencyPref = null; // settings.priceCurrency the current region was loaded for
  const autoTried = new Set();

  const own = (map, id) => (map && Object.hasOwn(map, id) ? map[id] : null);
  const report = (err) => lp.logError({ kind: 'stats-value', msg: String((err && err.message) || err), stack: String((err && err.stack) || '') });

  // ---------- money ----------
  // Symbols that stay unambiguous next to another currency ("US$19.99 ≈ A$31.40").
  const PREFIX = { USD: 'US$', AUD: 'A$', CAD: 'C$', NZD: 'NZ$', HKD: 'HK$', SGD: 'S$', MXN: 'MX$', BRL: 'R$', TWD: 'NT$', CNY: 'CN¥', JPY: 'JP¥' };
  const fmtCache = new Map();
  function formatter(cur, digits) {
    const key = cur + ':' + digits;
    if (!fmtCache.has(key)) {
      let f;
      try {
        const max = new Intl.NumberFormat('en', { style: 'currency', currency: cur }).resolvedOptions().maximumFractionDigits;
        const d = Math.min(digits, max);
        f = new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, currencyDisplay: 'narrowSymbol', minimumFractionDigits: d, maximumFractionDigits: d });
      } catch {
        f = new Intl.NumberFormat(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
      }
      fmtCache.set(key, f);
    }
    return fmtCache.get(key);
  }
  // explicit: spell out which dollar/yen it is.
  function money(n, cur, digits, explicit) {
    const parts = formatter(cur, digits).formatToParts(n);
    const sym = explicit && PREFIX[cur];
    return parts.map((p) => (p.type === 'currency' && sym ? sym : p.value)).join('');
  }
  const fmtHours = (h) => (h >= 100 ? Math.round(h).toLocaleString() : h.toFixed(1)) + ' h';
  const unitWord = (cur) => ({ USD: 'dollar', AUD: 'dollar', CAD: 'dollar', NZD: 'dollar', HKD: 'dollar', SGD: 'dollar', EUR: 'euro', GBP: 'pound' }[cur] || cur);
  const rating = (cph) => RATINGS.find((r) => cph < r.max);

  // ---------- price input ----------
  const SYMBOLS = {
    'us$': 'USD', 'a$': 'AUD', 'au$': 'AUD', 'c$': 'CAD', 'ca$': 'CAD', 'nz$': 'NZD', 'hk$': 'HKD', 's$': 'SGD', 'r$': 'BRL', 'mx$': 'MXN', 'nt$': 'TWD',
    '€': 'EUR', '£': 'GBP', '₹': 'INR', '₩': 'KRW', 'zł': 'PLN', '₺': 'TRY', '₽': 'RUB', '฿': 'THB', '₱': 'PHP', 'cn¥': 'CNY', 'jp¥': 'JPY',
  };
  const DOLLARS = new Set(['USD', 'AUD', 'CAD', 'NZD', 'HKD', 'SGD', 'MXN', 'TWD']);
  let known = null;
  function isCurrency(code) {
    if (!known) {
      try { known = new Set(Intl.supportedValuesOf('currency')); } catch { known = new Set(); }
    }
    return known.size ? known.has(code) : /^[A-Z]{3}$/.test(code);
  }

  // "12,99" and "12.99" are 12.99; "1,299", "1,299.00" and "1.299,00" are 1299.
  function parseNumber(s) {
    if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
    const dot = s.lastIndexOf('.'), comma = s.lastIndexOf(',');
    let norm;
    if (dot >= 0 && comma >= 0) {
      const dec = dot > comma ? '.' : ',';
      norm = s.split(dec === '.' ? ',' : '.').join('').replace(dec, '.');
    } else if (comma >= 0) {
      const parts = s.split(',');
      norm = parts.length === 2 && parts[1].length !== 3 ? parts.join('.') : parts.join('');
    } else {
      const parts = s.split('.');
      norm = parts.length > 2 ? parts.join('') : s;
    }
    const n = Number(norm);
    return Number.isFinite(n) ? n : null;
  }

  // Typed price -> { amount, currency } | { clear: true } | { error }. A bare number is in the
  // display currency; "US$20", "20 USD" or "€15" pick another.
  function parsePrice(raw, display) {
    const text = String(raw == null ? '' : raw).trim().toLowerCase();
    if (!text) return { clear: true };
    if (text === 'free') return { amount: 0, currency: display };
    const sym = text.replace(/[\d.,\s]/g, '');
    let currency = display;
    if (sym) {
      if (/^[a-z]{3}$/.test(sym) && isCurrency(sym.toUpperCase())) currency = sym.toUpperCase();
      else if (SYMBOLS[sym]) currency = SYMBOLS[sym];
      else if (sym === '$') currency = DOLLARS.has(display) ? display : 'USD';
      else if (sym === '¥') currency = display === 'CNY' ? 'CNY' : 'JPY';
      else if (sym === 'kr') currency = ['SEK', 'NOK', 'DKK', 'ISK'].includes(display) ? display : null;
      else currency = null;
      if (!currency) return { error: 'Unknown currency. Try a code, like 20 USD' };
    }
    const amount = parseNumber(text.replace(/[^\d.,]/g, ''));
    if (amount === null) return { error: 'Enter a number, like 19.99' };
    return { amount, currency };
  }

  // Amount in `from` -> display currency, using rates based on the display currency
  // ({ base, rates: { X: units of X per 1 base } }). null when it can't be converted.
  function convert(amount, from, display, table) {
    if (!Number.isFinite(amount)) return null;
    if (amount === 0 || from === display) return amount;
    if (!table || !table.ok || table.base !== display || !table.rates) return null;
    const r = table.rates[from];
    return typeof r === 'number' && r > 0 ? amount / r : null;
  }

  const display = () => region.currency;
  const toDisplay = (p) => convert(p.amount, p.currency, display(), rates);

  // ---------- loading ----------
  function load() {
    if (loading) return loading;
    loadError = null;
    currencyPref = state.settings.priceCurrency || '';
    loading = Promise.all([lp.prices.get(), lp.prices.region()])
      .then(([p, r]) => { prices = p || {}; region = r; draw(); autoFill(); })
      .catch((err) => { report(err); loadError = 'Couldn’t load prices.'; draw(); });
    return loading;
  }

  // Rates are only fetched once a price in another currency needs them.
  function ensureRates() {
    if (ratesAsked || !prices || !region) return;
    const cur = display();
    if (!Object.values(prices).some((p) => p.amount > 0 && p.currency !== cur)) return;
    ratesAsked = true;
    lp.prices.rates(cur)
      .then((r) => { rates = r; })
      .catch((err) => { report(err); rates = { ok: false, error: 'Couldn’t load exchange rates.' }; })
      .then(draw);
  }

  // The display currency setting changed (Settings): reload the region, then rates for it.
  function checkCurrencyPref() {
    const pref = state.settings.priceCurrency || '';
    if (pref === currencyPref) return;
    currencyPref = pref;
    lp.prices.region()
      .then((r) => {
        if (r.currency !== region.currency) { rates = null; ratesAsked = false; }
        region = r;
        draw();
      })
      .catch(report);
  }

  function render(section, c) {
    host = section;
    ctx = c;
    if (!prices || !region) { if (!loadError) load(); section.replaceChildren(); if (loadError) draw(); return; }
    checkCurrencyPref();
    draw();
    autoFill();
  }

  // ---------- Steam store prices ----------
  const played = () => ctx.games.filter((g) => g.playtime > 0);
  // No price yet, or a store price from before prices were looked up in this country's store.
  function needsStore(g) {
    const p = own(prices, g.id);
    return !p || (p.source === 'store' && p.cc !== region.country);
  }

  // Runs on first render and whenever the library gains played Steam games; each game once a session.
  function autoFill() {
    if (fill || !ctx || !prices || !region) return;
    const ids = played().filter((g) => g.source === 'steam' && !autoTried.has(g.id) && needsStore(g)).map((g) => g.id);
    if (!ids.length) return;
    for (const id of ids) autoTried.add(id);
    runFill(ids, { auto: true, force: false });
  }

  async function runFill(ids, { auto, force }) {
    if (fill || !ids.length) return;
    fill = { done: 0, total: ids.length, auto, cancel: false };
    fillNote = '';
    draw();
    let found = 0, failed = 0, limited = false, invalid = 0, error = '';
    for (let i = 0; i < ids.length && !fill.cancel; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      try {
        const res = await lp.prices.fetchStore(chunk, { save: true, force });
        if (!res || !res.ok) { failed += chunk.length; error = (res && res.error) || ''; }
        else {
          if (res.saved) prices = res.saved;
          found += Object.keys(res.prices).length;
          for (const f of res.failed) {
            if (f.reason === 'limited') limited = true;
            if (f.reason === 'invalid') invalid++;
            if (['error', 'limited', 'invalid'].includes(f.reason)) failed++;
          }
        }
      } catch (err) {
        report(err);
        failed += chunk.length;
      }
      fill.done = Math.min(ids.length, i + chunk.length);
      draw();
    }
    const cancelled = fill.cancel;
    fill = null;
    if (limited) fillNote = 'Steam is limiting requests right now. Try again in a minute.';
    else if (failed) fillNote = `Couldn’t get ${plural(failed, 'price')} from Steam${invalid ? ` (${invalid} out of range)` : ''}.`;
    ensureRates();
    draw();
    if (auto || (cancelled && !found)) return;
    if (found) toast(`Updated ${plural(found, 'Steam price')}`);
    else toast(fillNote || error || 'No store prices found', failed > 0);
  }

  // ---------- drawing ----------
  function draw() {
    if (!host || !ctx) return;
    if (loadError) {
      const panel = el('div', 'panel sv-panel');
      panel.append(el('h2', 'section-title', 'Value'), el('p', 'sv-note', loadError));
      host.replaceChildren(panel);
      return;
    }
    if (!prices || !region) return;
    ensureRates();
    const cur = display();
    const rows = played().map((g) => {
      const p = own(prices, g.id);
      const v = p ? toDisplay(p) : null;
      const h = (g.playtime || 0) / 60;
      return {
        g, p, v, h,
        usable: v !== null,
        cph: v === null ? null : (h > 0 ? v / h : Infinity),
        hpd: v === null ? null : (v > 0 ? h / v : Infinity),
      };
    });

    const panel = el('div', 'panel sv-panel');
    const head = el('div', 'sv-head');
    const titles = el('div', 'sv-titles');
    titles.append(el('h2', 'section-title', 'Value'), el('p', 'sv-sub', 'What each game cost against its total play time.'));
    head.append(titles, fillControl());
    panel.append(head);
    const status = statusLine();
    if (status) panel.append(status);
    panel.append(tiles(rows, cur));
    if (rows.length) {
      panel.append(table(rows, cur));
      panel.append(el('p', 'sv-note', 'Store prices are today’s list price, not what you paid. Click a price to correct it; add a currency to enter another one, like 20 USD.'));
      const unconverted = visiblePriced().filter(({ v }) => v === null).length;
      if (unconverted) {
        const why = rates && rates.ok ? 'no exchange rate for their currency' : 'exchange rates are unavailable';
        panel.append(el('p', 'sv-note sv-warn', `${plural(unconverted, 'price')} in other currencies ${unconverted === 1 ? 'is' : 'are'} not converted (${why}) and left out of the totals.`));
      }
    } else {
      panel.append(el('p', 'sv-note', 'Play time shows up here once you have played something.'));
    }
    host.replaceChildren(panel);
  }

  // Every priced game in the (visible) library, played or not, with its converted amount.
  function visiblePriced() {
    const out = [];
    for (const g of ctx.games) {
      const p = own(prices, g.id);
      if (p) out.push({ g, p, v: toDisplay(p) });
    }
    return out;
  }

  function statusLine() {
    const parts = [];
    const cur = display();
    const store = Object.values(prices).filter((p) => p.source === 'store' && p.cc === region.country);
    if (store.length) {
      const at = Math.max(0, ...store.map((p) => p.at || 0));
      parts.push(`Prices from the Steam store (${region.countryName})${at ? `, updated ${timeAgo(at)}` : ''}.`);
    }
    if (rates && rates.ok && Object.values(prices).some((p) => p.amount > 0 && p.currency !== cur)) {
      parts.push(`Other currencies converted to ${cur} at ECB rates from ${rates.date || 'today'}${rates.stale ? ' (offline)' : ''}.`);
    }
    if (fillNote && !fill) parts.push(fillNote);
    return parts.length ? el('p', 'sv-status', parts.join(' ')) : null;
  }

  function tile(label, value, sub) {
    const t = el('div', 'sv-tile');
    t.append(el('div', 'sv-tile-label', label), el('div', 'sv-tile-value', value));
    if (sub) t.append(el('div', 'sv-tile-sub', sub));
    return t;
  }

  function tiles(rows, cur) {
    const all = visiblePriced().filter(({ v }) => v !== null);
    const spent = all.reduce((s, x) => s + x.v, 0);
    const priced = rows.filter((r) => r.usable);
    const pricedSpent = priced.reduce((s, r) => s + r.v, 0);
    const pricedHours = priced.reduce((s, r) => s + r.h, 0);
    const missing = rows.filter((r) => !r.p).length;
    const best = priced.filter((r) => r.v > 0).sort((a, b) => b.hpd - a.hpd)[0]
      || priced.filter((r) => r.v === 0).sort((a, b) => b.h - a.h)[0];
    const wrap = el('div', 'sv-tiles');
    wrap.append(
      tile('Total spent', money(spent, cur, 0), plural(all.length, 'priced game')),
      tile('Cost per hour', pricedHours > 0 ? money(pricedSpent / pricedHours, cur, 2) : '—', 'Across priced games'),
      tile('Hours per ' + unitWord(cur), pricedSpent > 0 ? fmtHours(pricedHours / pricedSpent) : '—', 'Play time for each ' + unitWord(cur) + ' spent'),
      tile('Best value', best ? best.g.name : '—', best ? (best.v === 0 ? 'Free, ' + fmtHours(best.h) : money(best.cph, cur, 2) + '/h') : 'Add prices to see more'),
      tile('Without a price', String(missing), missing ? 'Add prices to see more' : 'Every played game is priced'),
    );
    return wrap;
  }

  function fillControl() {
    const box = el('div', 'sv-fill');
    if (fill) {
      // Results come back a batch at a time, so the bar has no count until the first batch is in.
      const verb = fill.auto ? 'Getting' : 'Refreshing';
      box.append(el('span', 'sv-fill-text', fill.done ? `${verb} Steam prices ${fill.done}/${fill.total}` : `${verb} Steam prices…`));
      const bar = el('div', 'sv-fill-bar' + (fill.done ? '' : ' busy'));
      const inner = el('div', 'sv-fill-in');
      if (fill.done) inner.style.width = (fill.done / fill.total) * 100 + '%';
      bar.append(inner);
      const stop = el('button', 'btn ghost small', 'Stop');
      stop.disabled = fill.cancel;
      stop.onclick = () => { if (fill) fill.cancel = true; stop.disabled = true; };
      box.append(bar, stop);
      return box;
    }
    // Every played Steam game except those with a price the user typed.
    const ids = played().filter((g) => g.source === 'steam' && (!own(prices, g.id) || own(prices, g.id).source === 'store')).map((g) => g.id);
    const btn = el('button', 'btn secondary small');
    btn.append(icon('refresh', 14), document.createTextNode('Refresh Steam prices'));
    btn.disabled = !ids.length;
    btn.dataset.tip = ids.length
      ? `Look up current prices for ${plural(ids.length, 'Steam game')} in the ${region.countryName} store. Prices you typed are kept`
      : 'No played Steam games without a typed price';
    btn.onclick = () => runFill(ids, { auto: false, force: true });
    box.append(btn);
    return box;
  }

  function sortRows(rows) {
    const val = (r) => {
      if (sortKey === 'hours') return r.h;
      if (sortKey === 'price') return r.usable ? r.v : null;
      if (sortKey === 'hpd') return r.hpd;
      return r.cph;
    };
    return rows.slice().sort((a, b) => {
      const x = val(a), y = val(b);
      if (x === null && y === null) return b.h - a.h;
      if (x === null) return 1;
      if (y === null) return -1;
      return x === y ? b.h - a.h : (x < y ? -sortDir : sortDir);
    });
  }

  function th(label, key, defaultDir) {
    const cell = el('th', 'sv-num');
    if (!key) { cell.textContent = label; return cell; }
    const b = el('button', 'sv-sort' + (sortKey === key ? ' active' : ''), label);
    if (sortKey === key) b.append(icon('chevron-down', 12));
    if (sortKey === key) b.classList.toggle('up', sortDir > 0);
    b.onclick = () => {
      if (sortKey === key) sortDir = -sortDir;
      else { sortKey = key; sortDir = defaultDir; }
      draw();
    };
    cell.append(b);
    return cell;
  }

  function thumb(g) {
    const t = el('div', 'sv-thumb');
    const urls = coverUrls(g);
    const fb = () => t.append(makeFallback(g));
    if (urls.length) t.append(artImg(urls, fb));
    else fb();
    return t;
  }

  function table(rows, cur) {
    const sorted = sortRows(rows);
    const shown = showAll ? sorted : sorted.slice(0, PAGE);
    const wrap = el('div', 'sv-table-wrap');
    const t = el('table', 'sv-table');
    const hr = el('tr');
    const nameTh = el('th', null, 'Game');
    nameTh.colSpan = 2;
    hr.append(nameTh, th('Price', 'price', -1), th('Played', 'hours', -1), th('Cost per hour', 'cph', 1), th('Hours per ' + unitWord(cur), 'hpd', -1), th('Value', null));
    const thead = el('thead');
    thead.append(hr);
    const tbody = el('tbody');
    for (const r of shown) tbody.append(row(r, cur));
    t.append(thead, tbody);
    wrap.append(t);
    if (sorted.length > PAGE) {
      const more = el('button', 'btn ghost small sv-more', showAll ? 'Show fewer' : `Show all ${sorted.length}`);
      more.onclick = () => { showAll = !showAll; draw(); };
      wrap.append(more);
    }
    return wrap;
  }

  function row(r, cur) {
    const tr = el('tr');
    const name = el('td', 'sv-name');
    const link = el('button', 'sv-name-btn', r.g.name);
    link.onclick = () => window.gamePage.open(r.g.id);
    name.append(link);
    const tdThumb = el('td', 'sv-thumb-cell');
    tdThumb.append(thumb(r.g));
    tr.append(tdThumb, name, priceCell(r, cur), el('td', 'sv-num', fmtDuration(r.g.playtime) || '—'));
    if (r.v === 0) {
      const td = el('td', 'sv-num');
      td.append(el('span', 'badge success', 'Free'));
      tr.append(el('td', 'sv-num sv-dim', '—'), el('td', 'sv-num sv-dim', '—'), td);
    } else if (r.usable) {
      tr.append(
        el('td', 'sv-num', Number.isFinite(r.cph) ? money(r.cph, cur, 2) + '/h' : '—'),
        el('td', 'sv-num', Number.isFinite(r.hpd) ? fmtHours(r.hpd) : '—'),
      );
      const td = el('td', 'sv-num');
      td.append(el('span', 'badge ' + rating(r.cph).cls, rating(r.cph).label));
      tr.append(td);
    } else if (r.p) {
      tr.append(el('td', 'sv-num sv-dim', 'Not converted'), el('td', 'sv-num sv-dim', '—'), el('td', 'sv-num'));
    } else {
      tr.append(el('td', 'sv-num sv-dim', '—'), el('td', 'sv-num sv-dim', '—'), el('td', 'sv-num'));
    }
    return tr;
  }

  function priceTip(r, cur) {
    const p = r.p;
    const where = p.source === 'store' ? `Steam store list price${p.cc === region.country ? ` (${region.countryName})` : ''}` : 'Your price';
    if (p.currency === cur || p.amount === 0) return `${where}. Click to edit`;
    if (r.v === null) return `${money(p.amount, p.currency, 2, true)}, not converted: no exchange rate. Click to edit`;
    return `${money(p.amount, p.currency, 2, true)} ≈ ${money(r.v, cur, 2, true)}. ${where}. Click to edit`;
  }

  function priceCell(r, cur) {
    const td = el('td', 'sv-num sv-price');
    const id = r.g.id;
    if (editing === id) {
      const input = el('input', 'sv-input');
      input.type = 'text';
      input.placeholder = money(0, cur, 2);
      input.value = !r.p ? '' : (r.p.currency === cur || r.p.amount === 0 ? String(r.p.amount) : `${r.p.amount} ${r.p.currency}`);
      input.setAttribute('aria-label', 'Price for ' + r.g.name);
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        editing = null;
        if (save) await savePrice(id, input.value);
        draw();
      };
      input.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      };
      input.onblur = () => { if (input.isConnected) finish(false); };
      td.append(input);
      requestAnimationFrame(() => { input.focus(); input.select(); });
      return td;
    }
    const open = () => { editing = id; draw(); };
    if (r.p) {
      let text;
      if (r.p.amount === 0) text = 'Free';
      else if (r.v === null) text = money(r.p.amount, r.p.currency, 2, true);
      else text = (r.p.currency === cur ? '' : '≈ ') + money(r.v, cur, 2);
      const b = el('button', 'sv-price-btn', text);
      b.dataset.tip = priceTip(r, cur);
      if (r.p.source === 'store') b.classList.add('store');
      if (r.v === null) b.classList.add('unconverted');
      b.onclick = open;
      td.append(b);
    } else {
      const b = el('button', 'btn ghost small sv-add');
      b.append(icon('plus', 12), document.createTextNode('Add price'));
      b.onclick = open;
      td.append(b);
    }
    return td;
  }

  async function savePrice(id, raw) {
    const parsed = parsePrice(raw, display());
    if (parsed.error) { toast(parsed.error, true); return; }
    try {
      const res = parsed.clear ? await lp.prices.set(id, null) : await lp.prices.set(id, parsed.amount, parsed.currency, 'user');
      if (res && res.ok) prices = res.prices;
      else toast((res && res.error) || 'Couldn’t save the price', true);
    } catch (err) { report(err); toast('Couldn’t save the price', true); }
    ensureRates();
  }

  window.StatsValue = {
    render,
    reload: () => { loading = null; prices = null; region = null; rates = null; ratesAsked = false; return load(); },
    parsePrice,
    convert,
  };
})();
