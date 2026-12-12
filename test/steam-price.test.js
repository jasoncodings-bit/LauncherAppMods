// Steam store price lookups (lib/steam-store.js): batch parsing, cache keyed by country, pacing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const stub = require('./helpers/electron-stub');
const store = require('../lib/steam-store');

const priced = (currency, initial, final = initial) => ({ success: true, data: { price_overview: { currency, initial, final, discount_percent: 0, initial_formatted: '', final_formatted: '' } } });
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

let n = 0;
const cacheFile = () => path.join(stub.paths.userData, `prices-${++n}.json`);

// A fake Steam: answers price_overview batches from `table` (appid -> entry) and full lookups from `full`.
function fakeSteam(table, full = {}) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    const u = new URL(url);
    const ids = u.searchParams.get('appids').split(',');
    const src = u.searchParams.get('filters') === 'price_overview' ? table : full;
    const body = {};
    for (const id of ids) body[id] = src[id] || { success: false };
    return json(200, body);
  };
  return { fetch, calls };
}
const deps = (fake, extra = {}) => ({ fetch: fake.fetch, sleep: async () => {}, knownFree: () => null, cacheFile: cacheFile(), ...extra });

test.beforeEach(() => store._resetPacing());

test('parsePriceBatch: several appids, paid, free, missing, malformed', () => {
  const out = store.parsePriceBatch({
    1: priced('AUD', 1450),
    2: { success: true, data: [] },
    3: { success: false },
    5: priced('AUD', 2999, 1499),
    6: { success: true, data: { price_overview: { currency: 'A$', initial: 100 } } },
  }, ['1', '2', '3', '4', '5', '6']);
  assert.deepEqual(out['1'], { status: 'price', amount: 14.5, final: 14.5, currency: 'AUD' });
  assert.deepEqual(out['2'], { status: 'none' });
  assert.deepEqual(out['3'], { status: 'missing' });
  assert.deepEqual(out['4'], { status: 'missing' });
  assert.equal(out['5'].amount, 29.99, 'list price, not the sale price');
  assert.equal(out['5'].final, 14.99);
  assert.deepEqual(out['6'], { status: 'none' });
  assert.deepEqual(store.parsePriceBatch(null, ['1']), { 1: { status: 'missing' } });
});

test('parseIsFree reads a full appdetails answer', () => {
  assert.equal(store.parseIsFree({ 9: { success: true, data: { is_free: true } } }, '9'), true);
  assert.equal(store.parseIsFree({ 9: { success: true, data: { is_free: false } } }, '9'), false);
  assert.equal(store.parseIsFree({ 9: { success: false } }, '9'), null);
});

test('fetchStorePrices batches with cc and filters, tells free from unsold', async () => {
  const fake = fakeSteam(
    { 10: priced('AUD', 1450), 20: { success: true, data: [] }, 30: { success: true, data: [] } },
    { 20: { success: true, data: { is_free: true } }, 30: { success: true, data: { is_free: false } } },
  );
  const r = await store.fetchStorePrices(['10', '20', '30', '40', 'x'], 'au', deps(fake));
  assert.deepEqual(r.results['10'], { amount: 14.5, currency: 'AUD' });
  assert.deepEqual(r.results['20'], { amount: 0, currency: '', free: true });
  assert.equal(r.failed['30'], 'no-price');
  assert.equal(r.failed['40'], 'unavailable');
  assert.equal(fake.calls.length, 3, 'one batch + one full lookup per app without a price');
  const first = new URL(fake.calls[0]);
  assert.equal(first.searchParams.get('appids'), '10,20,30,40');
  assert.equal(first.searchParams.get('cc'), 'au');
  assert.equal(first.searchParams.get('filters'), 'price_overview');
  await assert.rejects(store.fetchStorePrices(['10'], 'australia', deps(fake)), /country/);
});

test('free games known from the details cache need no extra request', async () => {
  const fake = fakeSteam({ 20: { success: true, data: [] } });
  const r = await store.fetchStorePrices(['20'], 'AU', deps(fake, { knownFree: (id) => (id === '20' ? true : null) }));
  assert.equal(r.results['20'].free, true);
  assert.equal(fake.calls.length, 1);
});

test('at most 20 appids per request, one request per pace slot', async () => {
  const table = {};
  const ids = [];
  for (let i = 1; i <= 45; i++) { ids.push(String(i)); table[i] = priced('AUD', 100 * i); }
  const fake = fakeSteam(table);
  const waits = [];
  let clock = 1000;
  const r = await store.fetchStorePrices(ids, 'AU', deps(fake, { sleep: async (ms) => { waits.push(ms); clock += ms; }, now: () => clock }));
  assert.equal(Object.keys(r.results).length, 45);
  assert.deepEqual(fake.calls.map((u) => new URL(u).searchParams.get('appids').split(',').length), [20, 20, 5]);
  assert.equal(waits.length, 2);
  for (const w of waits) assert.ok(w >= 1000, `waited ${w} ms`);
});

test('cache is keyed by cc and old entries without a currency are refetched', async () => {
  const file = cacheFile();
  fs.writeFileSync(file, JSON.stringify({ entries: { 'AU:10': { at: Date.now(), amount: 9.99 }, 'US:20': { at: Date.now(), amount: 4.99, currency: 'USD' } } }));
  const fake = fakeSteam({ 10: priced('AUD', 1450), 20: priced('AUD', 750) });
  const r = await store.fetchStorePrices(['10', '20'], 'AU', deps(fake, { cacheFile: file }));
  assert.deepEqual(r.results, { 10: { amount: 14.5, currency: 'AUD' }, 20: { amount: 7.5, currency: 'AUD' } });
  assert.equal(fake.calls.length, 1);

  // second run: served from cache, no request
  const again = await store.fetchStorePrices(['10', '20'], 'AU', deps(fake, { cacheFile: file }));
  assert.deepEqual(again.results, r.results);
  assert.equal(fake.calls.length, 1);
  // a different country is a different cache entry
  const us = fakeSteam({ 10: priced('USD', 999) });
  const r2 = await store.fetchStorePrices(['10'], 'US', deps(us, { cacheFile: file }));
  assert.deepEqual(r2.results['10'], { amount: 9.99, currency: 'USD' });
  assert.equal(us.calls.length, 1);
  // force skips the cache
  await store.fetchStorePrices(['10'], 'AU', deps(fake, { cacheFile: file, force: true }));
  assert.equal(fake.calls.length, 2);
});

test('rate limit and failures are reported per app, nothing cached', async () => {
  const file = cacheFile();
  const limited = { calls: 0, fetch: async () => { limited.calls++; return json(429, null); } };
  const r = await store.fetchStorePrices(['1', '2'], 'AU', deps(limited, { cacheFile: file }));
  assert.deepEqual(r.failed, { 1: 'limited', 2: 'limited' });
  assert.deepEqual(r.results, {});
  assert.equal(fs.existsSync(file), false);
  // while backing off, no request is made
  const r2 = await store.fetchStorePrices(['3'], 'AU', deps(limited, { cacheFile: file }));
  assert.equal(r2.failed['3'], 'limited');
  assert.equal(limited.calls, 1);

  store._resetPacing();
  const down = { fetch: async () => { throw new TypeError('fetch failed'); } };
  const r3 = await store.fetchStorePrices(['4'], 'AU', deps(down, { cacheFile: file }));
  assert.equal(r3.failed['4'], 'error');
});
