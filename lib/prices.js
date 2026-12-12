// What the user paid for each game, for the "Value" stats section:
//   data.prices = { [gameId]: { amount, currency, source: 'user' | 'store', cc?, at? } }
// cc and at are kept on store prices: the Steam regional store they came from and when.
// The change functions take a loaded data object and return the IPC result; register()
// saves the data whenever that result is ok.
// Also here: the system's country and currency, Steam store price lookups (lib/steam-store.js)
// and daily exchange rates (ECB data via Frankfurter), cached in userData for 24 hours.
const path = require('path');
const fs = require('fs');
const { isId } = require('./ipc-guards');
const steamStore = require('./steam-store');

// Generous enough for currencies with large units (IDR, VND, KRW); it only stops garbage.
const MAX_AMOUNT = 1e9;
const MAX_ENTRIES = 20000;
const MAX_ID = 200;
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_FETCH_IDS = 200;
const CURRENCY_RE = /^[A-Z]{3}$/;
const CC_RE = /^[A-Z]{2}$/;
const SOURCES = ['user', 'store'];
const RATES_TTL = 24 * 3600 * 1000;
const RATES_URL = 'https://api.frankfurter.dev/v1/latest';

const validId = (id) => isId(id, MAX_ID) && !RESERVED.has(id);
const validAmount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_AMOUNT;
const round = (v) => Math.round(v * 100) / 100;

// The data file may be hand-edited: keep every usable entry and never throw.
// Maps have no prototype, so a game id can never collide with Object.prototype members.
function normalize(map) {
  const out = Object.create(null);
  if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
  let n = 0;
  for (const [id, p] of Object.entries(map)) {
    if (n >= MAX_ENTRIES) break;
    if (!validId(id) || !p || typeof p !== 'object' || !validAmount(p.amount)) continue;
    const entry = {
      amount: round(p.amount),
      currency: typeof p.currency === 'string' && CURRENCY_RE.test(p.currency) ? p.currency : 'USD',
      source: SOURCES.includes(p.source) ? p.source : 'user',
    };
    if (entry.source === 'store') {
      if (typeof p.cc === 'string' && CC_RE.test(p.cc)) entry.cc = p.cc;
      if (Number.isFinite(p.at) && p.at > 0) entry.at = p.at;
    }
    out[id] = entry;
    n++;
  }
  return out;
}

// hasGame: optional (id) => bool; a new price is only accepted for a game in the library.
function set(data, gameId, amount, currency = 'USD', source = 'user', hasGame = null) {
  if (!validId(gameId)) return { ok: false, error: 'Invalid game.' };
  const prices = normalize(data.prices);
  if (amount === null || amount === undefined) {
    delete prices[gameId];
  } else {
    if (hasGame && !hasGame(gameId)) return { ok: false, error: 'Game not found.' };
    if (!validAmount(amount)) return { ok: false, error: `Enter a price between 0 and ${MAX_AMOUNT.toLocaleString('en-US')}.` };
    const cur = typeof currency === 'string' ? currency.toUpperCase() : '';
    if (!CURRENCY_RE.test(cur)) return { ok: false, error: 'Invalid currency.' };
    if (!SOURCES.includes(source)) return { ok: false, error: 'Invalid source.' };
    if (!Object.hasOwn(prices, gameId) && Object.keys(prices).length >= MAX_ENTRIES) return { ok: false, error: 'Too many prices.' };
    prices[gameId] = { amount: round(amount), currency: cur, source };
  }
  data.prices = prices;
  return { ok: true, prices };
}

// Store prices found by a lookup: never replaces a price the user typed.
// found: { [gameId]: { amount, currency } }. Returns { written, rejected: [gameId] }.
function applyStore(data, found, cc, at) {
  const prices = normalize(data.prices);
  let written = 0;
  const rejected = [];
  for (const [id, p] of Object.entries(found)) {
    if (!validId(id) || !p || !validAmount(p.amount) || !CURRENCY_RE.test(p.currency)) { rejected.push(id); continue; }
    const old = Object.hasOwn(prices, id) ? prices[id] : null;
    if (old && old.source === 'user') continue;
    if (!old && Object.keys(prices).length >= MAX_ENTRIES) { rejected.push(id); continue; }
    prices[id] = { amount: round(p.amount), currency: p.currency, source: 'store', cc, at };
    written++;
  }
  data.prices = prices;
  return { written, rejected };
}

// ---------- country and currency ----------
const EURO = ['AT', 'BE', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK', 'AD', 'MC', 'SM', 'VA', 'ME', 'XK'];
const COUNTRY_CURRENCY = {
  US: 'USD', AU: 'AUD', NZ: 'NZD', CA: 'CAD', GB: 'GBP', IM: 'GBP', JE: 'GBP', GG: 'GBP', CH: 'CHF', LI: 'CHF',
  JP: 'JPY', CN: 'CNY', HK: 'HKD', MO: 'MOP', TW: 'TWD', KR: 'KRW', SG: 'SGD', MY: 'MYR', TH: 'THB', ID: 'IDR',
  PH: 'PHP', VN: 'VND', IN: 'INR', PK: 'PKR', BD: 'BDT', LK: 'LKR', AE: 'AED', SA: 'SAR', QA: 'QAR', KW: 'KWD',
  BH: 'BHD', OM: 'OMR', IL: 'ILS', TR: 'TRY', EG: 'EGP', ZA: 'ZAR', NG: 'NGN', KE: 'KES', MA: 'MAD',
  SE: 'SEK', NO: 'NOK', DK: 'DKK', IS: 'ISK', PL: 'PLN', CZ: 'CZK', HU: 'HUF', RO: 'RON', BG: 'BGN', RS: 'RSD',
  UA: 'UAH', RU: 'RUB', BY: 'BYN', KZ: 'KZT', GE: 'GEL', AZ: 'AZN', AM: 'AMD',
  MX: 'MXN', BR: 'BRL', AR: 'ARS', CL: 'CLP', CO: 'COP', PE: 'PEN', UY: 'UYU', CR: 'CRC',
};
for (const c of EURO) COUNTRY_CURRENCY[c] = 'EUR';

const currencyFor = (cc) => COUNTRY_CURRENCY[cc] || 'USD';

// Currencies the exchange rates cover (ECB reference rates), offered as display currencies.
const RATE_CURRENCIES = ['AUD', 'BGN', 'BRL', 'CAD', 'CHF', 'CNY', 'CZK', 'DKK', 'EUR', 'GBP', 'HKD', 'HUF', 'IDR', 'ILS', 'INR', 'ISK',
  'JPY', 'KRW', 'MXN', 'MYR', 'NOK', 'NZD', 'PHP', 'PLN', 'RON', 'SEK', 'SGD', 'THB', 'TRY', 'USD', 'ZAR'];

function regionOf(locale) {
  try { return new Intl.Locale(locale).maximize().region || ''; } catch { return ''; }
}

// The Windows region (Settings > Time & language > Region), then the locale's region, then US.
function systemCountry(app) {
  try {
    const c = app && typeof app.getLocaleCountryCode === 'function' ? String(app.getLocaleCountryCode() || '').toUpperCase() : '';
    if (CC_RE.test(c)) return c;
  } catch {}
  const locales = [];
  try { if (app && typeof app.getSystemLocale === 'function') locales.push(app.getSystemLocale()); } catch {}
  try { if (app && typeof app.getLocale === 'function') locales.push(app.getLocale()); } catch {}
  try { locales.push(Intl.DateTimeFormat().resolvedOptions().locale); } catch {}
  for (const l of locales) {
    const r = l ? regionOf(l) : '';
    if (CC_RE.test(r)) return r;
  }
  return 'US';
}

function countryName(cc) {
  try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(cc) || cc; } catch { return cc; }
}

// settings.priceCurrency (one of `currencies`, or '' for automatic) overrides the country's
// currency for display. defaultCurrency is the automatic choice.
function region(app, settings) {
  const country = systemCountry(app);
  const defaultCurrency = currencyFor(country);
  const override = settings && typeof settings.priceCurrency === 'string' ? settings.priceCurrency.toUpperCase() : '';
  const currencies = RATE_CURRENCIES.includes(defaultCurrency) ? RATE_CURRENCIES : [...RATE_CURRENCIES, defaultCurrency].sort();
  return {
    country,
    countryName: countryName(country),
    currency: currencies.includes(override) ? override : defaultCurrency,
    defaultCurrency,
    currencies,
  };
}

// ---------- exchange rates ----------
// Frankfurter answers { amount, base, date, rates: { AUD: 1.53, ... } }: 1 base = rates[X] X.
function parseRates(json, base) {
  if (!json || typeof json !== 'object' || String(json.base).toUpperCase() !== base || !json.rates || typeof json.rates !== 'object') return null;
  const rates = {};
  for (const [k, v] of Object.entries(json.rates)) {
    const code = String(k).toUpperCase();
    if (CURRENCY_RE.test(code) && typeof v === 'number' && Number.isFinite(v) && v > 0) rates[code] = v;
  }
  rates[base] = 1;
  return { base, date: typeof json.date === 'string' ? json.date.slice(0, 10) : '', rates };
}

// Converts an amount into the rates' base currency; null when it can't.
function convert(amount, from, table) {
  if (!Number.isFinite(amount)) return null;
  if (amount === 0) return 0;
  if (!table || !table.rates) return null;
  if (from === table.base) return amount;
  const r = table.rates[from];
  return r ? amount / r : null;
}

async function loadRates(base, { cacheDir, fetchFn = (...a) => fetch(...a), now = Date.now, force = false } = {}) {
  const file = path.join(cacheDir, `rates-${base}.json`);
  let cached = null;
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    const parsed = c && Number.isFinite(c.at) ? parseRates(c, base) : null;
    if (parsed) cached = { ...parsed, at: c.at };
  } catch {}
  if (cached && !force && now() - cached.at < RATES_TTL) return { ok: true, ...cached };
  try {
    const r = await fetchFn(`${RATES_URL}?base=${base}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
    if (!r.ok) throw new Error(r.status === 404 ? `No exchange rates for ${base}.` : `Exchange rates returned HTTP ${r.status}.`);
    const parsed = parseRates(await r.json(), base);
    if (!parsed) throw new Error('Exchange rates came back in an unexpected format.');
    const fresh = { ...parsed, at: now() };
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify({ base: fresh.base, date: fresh.date, rates: fresh.rates, at: fresh.at }));
      fs.renameSync(file + '.tmp', file);
    } catch {}
    return { ok: true, ...fresh };
  } catch (e) {
    if (cached) return { ok: true, ...cached, stale: true };
    const msg = e && (e.name === 'TimeoutError' || e.message === 'fetch failed') ? 'Couldn’t reach the exchange rate service.' : (e && e.message) || String(e);
    return { ok: false, error: msg };
  }
}

// ---------- IPC ----------
// getGame: (id) => library entry or undefined. Prices are only set for games in the library, and
// the Steam appid always comes from the library entry, never from the renderer.
function register({ ipcMain, loadData, saveData, getGame, app }) {
  const hasGame = (id) => !!getGame(id);
  const cacheDir = () => path.join(app.getPath('userData'), 'cache');
  const currentRegion = () => region(app, loadData().settings);

  ipcMain.handle('prices:get', () => normalize(loadData().prices));
  ipcMain.handle('prices:set', (_e, gameId, amount, currency, source) => {
    const data = loadData();
    const result = set(data, gameId, amount, currency, source === undefined ? 'user' : source, hasGame);
    if (result.ok) saveData(data);
    return result;
  });
  ipcMain.handle('prices:region', () => currentRegion());
  ipcMain.handle('prices:rates', (_e, base) => {
    const cur = typeof base === 'string' && CURRENCY_RE.test(base.toUpperCase()) ? base.toUpperCase() : currentRegion().currency;
    return loadRates(cur, { cacheDir: cacheDir() });
  });

  // opts: { force } skips the price cache; { save } stores the results as 'store' prices.
  ipcMain.handle('prices:fetchStore', async (_e, gameIds, opts) => {
    if (!Array.isArray(gameIds)) return { ok: false, error: 'Invalid games.' };
    const ids = [...new Set(gameIds.filter(validId))].slice(0, MAX_FETCH_IDS);
    const force = !!(opts && opts.force);
    const save = !!(opts && opts.save);
    const { country, currency } = currentRegion();
    const failed = [];
    const byApp = new Map();
    for (const id of ids) {
      const g = getGame(id);
      const appid = g && g.source === 'steam' ? String(g.appid || '') : '';
      if (!/^\d{1,10}$/.test(appid)) { failed.push({ id, reason: 'not-steam' }); continue; }
      if (!byApp.has(appid)) byApp.set(appid, []);
      byApp.get(appid).push(id);
    }
    let res;
    try {
      res = await steamStore.fetchStorePrices([...byApp.keys()], country, { force });
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
    const prices = Object.create(null);
    for (const [appid, gids] of byApp) {
      const r = res.results[appid];
      for (const id of gids) {
        if (r) prices[id] = { amount: r.free ? 0 : r.amount, currency: r.free || !r.currency ? currency : r.currency };
        else failed.push({ id, reason: res.failed[appid] || 'error' });
      }
    }
    const out = { ok: true, prices, failed, country, at: res.at };
    if (save) {
      const data = loadData();
      const { written, rejected } = applyStore(data, prices, country, res.at);
      for (const id of rejected) { delete prices[id]; failed.push({ id, reason: 'invalid' }); }
      out.written = written;
      if (written) saveData(data);
      out.saved = normalize(data.prices);
    }
    return out;
  });
}

module.exports = {
  normalize, set, applyStore, register, region, RATE_CURRENCIES, systemCountry, currencyFor, parseRates, convert, loadRates, MAX_AMOUNT,
};
