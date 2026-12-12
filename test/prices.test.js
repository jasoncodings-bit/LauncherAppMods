const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const stub = require('./helpers/electron-stub');
const prices = require('../lib/prices');
const steamStore = require('../lib/steam-store');

test('set, update and remove', () => {
  const data = {};
  const a = prices.set(data, 'steam:1', 19.999, 'usd');
  assert.equal(a.ok, true);
  assert.deepEqual({ ...data.prices['steam:1'] }, { amount: 20, currency: 'USD', source: 'user' });
  assert.equal(prices.set(data, 'steam:2', 0, 'EUR', 'store').ok, true);
  assert.equal(data.prices['steam:2'].source, 'store');
  assert.equal(prices.set(data, 'steam:1', 5, 'USD').prices['steam:1'].amount, 5);
  const r = prices.set(data, 'steam:1', null);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.prices), ['steam:2']);
});

test('validation', () => {
  const data = {};
  assert.equal(prices.set(data, '', 5, 'USD').ok, false);
  assert.equal(prices.set(data, 42, 5, 'USD').ok, false);
  assert.equal(prices.set(data, 'x'.repeat(201), 5, 'USD').ok, false);
  assert.equal(prices.set(data, 'g', -1, 'USD').ok, false);
  assert.equal(prices.set(data, 'g', prices.MAX_AMOUNT + 1, 'USD').ok, false);
  assert.equal(prices.set(data, 'g', NaN, 'USD').ok, false);
  assert.equal(prices.set(data, 'g', '5', 'USD').ok, false);
  assert.equal(prices.set(data, 'g', 5, 'DOLLARS').ok, false);
  assert.equal(prices.set(data, 'g', 5, 'USD', 'hacker').ok, false);
  assert.equal(prices.set(data, 'g', 5, 'USD', 'user', () => false).ok, false, 'not in the library');
  assert.equal(data.prices, undefined);
  assert.equal(prices.set(data, 'g', 250000, 'IDR').ok, true, 'large-unit currencies fit');
});

test('prototype keys cannot be used as game ids', () => {
  const data = {};
  for (const id of ['__proto__', 'constructor', 'prototype']) assert.equal(prices.set(data, id, 5, 'USD').ok, false, id);
  const out = prices.normalize(JSON.parse('{"__proto__": {"amount": 1, "currency": "USD"}, "toString": {"amount": 2, "currency": "USD"}}'));
  assert.equal(Object.getPrototypeOf(out), null);
  assert.deepEqual(Object.keys(out), ['toString']);
  // 'toString' is an ordinary id, not an existing entry
  const d2 = {};
  assert.equal(prices.set(d2, 'toString', 3, 'USD').ok, true);
  assert.equal(d2.prices.toString.amount, 3);
});

test('normalize drops bad entries and keeps store metadata', () => {
  const out = prices.normalize({ a: { amount: 3, currency: 'GBP', source: 'store', cc: 'GB', at: 5 }, b: { amount: -2 }, c: null, d: { amount: 1, currency: 'x', cc: 'AU' } });
  assert.deepEqual({ ...out }, { a: { amount: 3, currency: 'GBP', source: 'store', cc: 'GB', at: 5 }, d: { amount: 1, currency: 'USD', source: 'user' } });
  assert.deepEqual({ ...prices.normalize([1, 2]) }, {});
});

test('applyStore never replaces a typed price and rejects bad values', () => {
  const data = { prices: { a: { amount: 10, currency: 'USD', source: 'user' }, b: { amount: 5, currency: 'USD', source: 'store' } } };
  const r = prices.applyStore(data, { a: { amount: 14.5, currency: 'AUD' }, b: { amount: 7.5, currency: 'AUD' }, c: { amount: 0, currency: 'AUD' }, d: { amount: -1, currency: 'AUD' } }, 'AU', 123);
  assert.deepEqual(r, { written: 2, rejected: ['d'] });
  assert.deepEqual({ ...data.prices.a }, { amount: 10, currency: 'USD', source: 'user' });
  assert.deepEqual({ ...data.prices.b }, { amount: 7.5, currency: 'AUD', source: 'store', cc: 'AU', at: 123 });
  assert.equal(data.prices.c.amount, 0);
});

test('system country and currency', () => {
  assert.equal(prices.systemCountry({ getLocaleCountryCode: () => 'AU' }), 'AU');
  assert.equal(prices.systemCountry({ getLocaleCountryCode: () => '', getSystemLocale: () => 'en-NZ' }), 'NZ');
  assert.equal(prices.systemCountry({ getLocaleCountryCode: () => { throw new Error('x'); }, getLocale: () => 'de-DE' }), 'DE');
  const r = prices.region({ getLocaleCountryCode: () => 'AU' }, {});
  assert.equal(r.country, 'AU');
  assert.equal(r.countryName, 'Australia');
  assert.equal(r.currency, 'AUD');
  assert.equal(r.defaultCurrency, 'AUD');
  assert.ok(r.currencies.includes('USD') && r.currencies.includes('AUD'));
  assert.equal(prices.region({ getLocaleCountryCode: () => 'FR' }, {}).currency, 'EUR');
  const usd = prices.region({ getLocaleCountryCode: () => 'AU' }, { priceCurrency: 'USD' });
  assert.equal(usd.currency, 'USD');
  assert.equal(usd.defaultCurrency, 'AUD');
  assert.equal(prices.region({ getLocaleCountryCode: () => 'AU' }, { priceCurrency: 'XYZ' }).currency, 'AUD', 'unsupported override is ignored');
  assert.equal(prices.region({ getLocaleCountryCode: () => 'AU' }, { priceCurrency: '' }).currency, 'AUD');
  // a country whose currency has no ECB rate can still pick it
  const ar = prices.region({ getLocaleCountryCode: () => 'AR' }, {});
  assert.equal(ar.currency, 'ARS');
  assert.ok(ar.currencies.includes('ARS'));
});

test('priceCurrency setting is a currency code or empty', () => {
  const { checkSetting } = require('../lib/ipc-guards');
  assert.equal(checkSetting('priceCurrency', 'USD'), null);
  assert.equal(checkSetting('priceCurrency', ''), null);
  assert.equal(checkSetting('priceCurrency', undefined), null);
  for (const bad of ['usd', 'US', 'DOLLARS', 5, null, ['USD'], { c: 'USD' }]) assert.ok(checkSetting('priceCurrency', bad), JSON.stringify(bad));
});

const RATES_AUD = { amount: 1, base: 'AUD', date: '2026-12-11', rates: { USD: 0.6533, EUR: 0.6038, CNY: 4.3647 } };

test('conversion math with mocked rates', () => {
  const table = prices.parseRates(RATES_AUD, 'AUD');
  assert.equal(table.rates.AUD, 1);
  assert.equal(prices.convert(19.99, 'AUD', table), 19.99);
  assert.equal(Math.round(prices.convert(19.99, 'USD', table) * 100) / 100, 30.6);
  assert.equal(prices.convert(0, 'XYZ', null), 0, 'free is free in any currency');
  assert.equal(prices.convert(5, 'XYZ', table), null);
  assert.equal(prices.convert(5, 'USD', null), null);
  assert.equal(prices.parseRates({ base: 'USD', rates: {} }, 'AUD'), null, 'wrong base');
  assert.equal(prices.parseRates(null, 'AUD'), null);
  assert.deepEqual(prices.parseRates({ base: 'AUD', date: 'x', rates: { USD: -1, eur: 0.6, BAD: 'x' } }, 'AUD').rates, { EUR: 0.6, AUD: 1 });
});

test('rates are cached for 24 hours and fail soft', async () => {
  const cacheDir = path.join(stub.paths.userData, 'rates-test');
  let clock = 1e12;
  let calls = 0;
  let up = true;
  const fetchFn = async (url) => {
    calls++;
    assert.match(url, /^https:\/\/api\.frankfurter\.dev\/v1\/latest\?base=[A-Z]{3}$/);
    if (!up) throw new TypeError('fetch failed');
    return { ok: true, status: 200, json: async () => RATES_AUD };
  };
  const opts = { cacheDir, fetchFn, now: () => clock };
  const a = await prices.loadRates('AUD', opts);
  assert.equal(a.ok, true);
  assert.equal(a.rates.USD, 0.6533);
  await prices.loadRates('AUD', opts);
  assert.equal(calls, 1, 'served from cache');
  clock += 25 * 3600 * 1000;
  up = false;
  const stale = await prices.loadRates('AUD', opts);
  assert.equal(stale.ok, true);
  assert.equal(stale.stale, true);
  assert.equal(calls, 2);
  const none = await prices.loadRates('NZD', opts);
  assert.equal(none.ok, false);
  assert.match(none.error, /exchange rate/);
});

// renderer/stats-value.js keeps its pure helpers on window.StatsValue.
const win = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../renderer/stats-value.js'), 'utf8'), { window: win, Intl, Object, Number, String, Math, Set, Map });
const convert = win.StatsValue.convert;
const parsePrice = (...a) => ({ ...win.StatsValue.parsePrice(...a) }); // copy out of the vm realm for deepEqual

test('price input parsing', () => {
  assert.deepEqual(parsePrice('12,99', 'AUD'), { amount: 12.99, currency: 'AUD' });
  assert.deepEqual(parsePrice('12.99', 'AUD'), { amount: 12.99, currency: 'AUD' });
  assert.deepEqual(parsePrice('1,299', 'AUD'), { amount: 1299, currency: 'AUD' });
  assert.deepEqual(parsePrice('1.299,50', 'EUR'), { amount: 1299.5, currency: 'EUR' });
  assert.deepEqual(parsePrice('US$20', 'AUD'), { amount: 20, currency: 'USD' });
  assert.deepEqual(parsePrice('20 usd', 'AUD'), { amount: 20, currency: 'USD' });
  assert.deepEqual(parsePrice('EUR 15', 'AUD'), { amount: 15, currency: 'EUR' });
  assert.deepEqual(parsePrice('€15', 'AUD'), { amount: 15, currency: 'EUR' });
  assert.deepEqual(parsePrice('A$14.50', 'USD'), { amount: 14.5, currency: 'AUD' });
  assert.deepEqual(parsePrice('$20', 'AUD'), { amount: 20, currency: 'AUD' });
  assert.deepEqual(parsePrice('$20', 'EUR'), { amount: 20, currency: 'USD' });
  assert.deepEqual(parsePrice('free', 'AUD'), { amount: 0, currency: 'AUD' });
  assert.deepEqual(parsePrice(' Free ', 'AUD'), { amount: 0, currency: 'AUD' });
  assert.deepEqual(parsePrice('', 'AUD'), { clear: true });
  assert.ok(parsePrice('abc', 'AUD').error);
  assert.ok(parsePrice('20 dollars', 'AUD').error);
  assert.ok(parsePrice('USD', 'AUD').error);
  assert.ok(parsePrice('1.2.3,4,5', 'AUD').error);
});

test('renderer conversion uses rates based on the display currency', () => {
  const table = { ok: true, base: 'AUD', rates: { AUD: 1, USD: 0.6533 } };
  assert.equal(convert(10, 'AUD', 'AUD', null), 10);
  assert.equal(Math.round(convert(19.99, 'USD', 'AUD', table) * 100) / 100, 30.6);
  assert.equal(convert(0, 'USD', 'AUD', null), 0);
  assert.equal(convert(10, 'USD', 'AUD', null), null);
  assert.equal(convert(10, 'USD', 'AUD', { ok: false }), null);
  assert.equal(convert(10, 'USD', 'EUR', table), null, 'rates for another base are not used');
  assert.equal(convert(10, 'GBP', 'AUD', table), null);
});

test('prices IPC: set/get, library check, store fill', async () => {
  let saved = 0;
  let data = { settings: {}, prices: {} };
  const library = new Map([
    ['steam:10', { id: 'steam:10', source: 'steam', appid: '10' }],
    ['steam:20', { id: 'steam:20', source: 'steam', appid: '20' }],
    ['epic:x', { id: 'epic:x', source: 'epic' }],
  ]);
  prices.register({
    ipcMain: stub.electron.ipcMain,
    loadData: () => data,
    saveData: (d) => { data = d; saved++; },
    getGame: (id) => library.get(id),
    app: { getPath: stub.electron.app.getPath, getLocaleCountryCode: () => 'AU' },
  });
  const { invoke } = stub;

  assert.equal((await invoke('prices:region')).currency, 'AUD');
  data.settings.priceCurrency = 'USD';
  assert.equal((await invoke('prices:region')).currency, 'USD', 'follows the setting');
  data.settings.priceCurrency = '';
  assert.equal((await invoke('prices:set', 'steam:10', 9.5, 'USD')).ok, true);
  assert.equal((await invoke('prices:set', 'steam:99', 9.5, 'USD')).ok, false, 'not in the library');
  assert.equal((await invoke('prices:set', 'steam:10', 9.5, 'USD', 'bogus')).ok, false, 'source is validated');
  assert.equal((await invoke('prices:set', '__proto__', 1, 'USD')).ok, false);
  assert.deepEqual({ ...(await invoke('prices:get'))['steam:10'] }, { amount: 9.5, currency: 'USD', source: 'user' });
  assert.equal(saved, 1);

  // the appid comes from the library; a typed price is kept
  steamStore._resetPacing();
  const urls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    urls.push(url);
    return { ok: true, status: 200, json: async () => ({ 10: { success: true, data: { price_overview: { currency: 'AUD', initial: 1450, final: 1450 } } }, 20: { success: true, data: { price_overview: { currency: 'AUD', initial: 2995, final: 2995 } } } }) };
  };
  try {
    const r = await invoke('prices:fetchStore', ['steam:10', 'steam:20', 'epic:x', 'nope', 7], { save: true });
    assert.equal(r.ok, true);
    assert.deepEqual({ ...r.prices }, { 'steam:10': { amount: 14.5, currency: 'AUD' }, 'steam:20': { amount: 29.95, currency: 'AUD' } });
    assert.deepEqual(r.failed.map((f) => f.id).sort(), ['epic:x', 'nope']);
    assert.equal(r.written, 1);
    assert.equal(r.saved['steam:10'].source, 'user');
    assert.equal(r.saved['steam:20'].source, 'store');
    assert.equal(r.saved['steam:20'].cc, 'AU');
    assert.match(urls[0], /appids=10,20&cc=au&filters=price_overview/);
    assert.equal((await invoke('prices:fetchStore', 'steam:10')).ok, false);
  } finally {
    globalThis.fetch = realFetch;
  }
});
