const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const stub = require('./helpers/electron-stub');
const { response } = require('./helpers/fixtures');

// a junk index.json written before the module loads: keys that aren't sha1 hashes are dropped
const cacheDir = path.join(stub.paths.userData, 'image-cache');
fs.mkdirSync(cacheDir, { recursive: true });
fs.writeFileSync(path.join(cacheDir, 'index.json'), JSON.stringify({ '..\\..\\..\\victim.txt': { url: 'x', size: 999999999999, used: 0 }, ['a'.repeat(40)]: { url: 'x', size: 1 } }));

const imageCache = require('../lib/image-cache');
const { upstream, handle } = imageCache._test;
imageCache.register();

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

test('index keys that are not sha1 hashes are dropped on load', () => {
  assert.deepEqual(Object.keys(imageCache._test.index), ['a'.repeat(40)]);
  assert.equal(imageCache.totalBytes, 1);
});

test('upstream: steam art maps to the Steam CDN', () => {
  assert.equal(upstream('lpimg://steam/440/header.jpg'), 'https://cdn.cloudflare.steamstatic.com/steam/apps/440/header.jpg');
  assert.equal(upstream('lpimg://steam/440/sub/library_600x900.jpg'), 'https://cdn.cloudflare.steamstatic.com/steam/apps/440/sub/library_600x900.jpg');
  for (const bad of ['lpimg://steam/abc/header.jpg', 'lpimg://steam/440/%2e%2e/%2e%2e/x.jpg', 'lpimg://steam/440/a%5Cb.jpg', 'lpimg://steam/440/', 'lpimg://steam/440/..%2f..%2fx'])
    assert.equal(upstream(bad), null, bad);
});

test('upstream: img only proxies https URLs on allow-listed hosts', () => {
  const ok = 'https://raw.githubusercontent.com/o/r/HEAD/m/thumb.png';
  assert.equal(upstream(`lpimg://img/?u=${encodeURIComponent(ok)}`), ok);
  for (const bad of [
    'https://evil.example.com/x.png',
    'http://raw.githubusercontent.com/x.png',
    'file:///C:/Windows/win.ini',
    'file://raw.githubusercontent.com/C:/x',
    'https://raw.githubusercontent.com.evil.com/x.png',
    'https://evil.com/?raw.githubusercontent.com',
    'https://evil.com#raw.githubusercontent.com',
    'https://user:pw@raw.githubusercontent.com/x.png',
    'https://raw.githubusercontent.com:8443/x.png',
    'https://127.0.0.1/x.png',
    'C:\\Windows\\win.ini',
    'javascript:alert(1)',
    '',
  ]) assert.equal(upstream(`lpimg://img/?u=${encodeURIComponent(bad)}`), null, bad);
  assert.equal(upstream('lpimg://img/'), null);
  assert.equal(upstream('lpimg://file/C:/Windows/win.ini'), null);
  assert.equal(upstream('lpimg://localhost/x'), null);
});

test('toCached only rewrites allow-listed https URLs', () => {
  assert.match(imageCache.toCached('https://raw.githubusercontent.com/a.png'), /^lpimg:\/\/img\/\?u=/);
  assert.equal(imageCache.toCached('https://evil.com/a.png'), 'https://evil.com/a.png');
  assert.equal(imageCache.toCached('file:///C:/x.png'), 'file:///C:/x.png');
});

test('handle: disallowed requests never reach the network or the disk', async () => {
  stub.calls.netFetch.length = 0;
  for (const u of ['lpimg://img/?u=' + encodeURIComponent('https://evil.example.com/a.png'), 'lpimg://img/?u=' + encodeURIComponent('file:///C:/Windows/win.ini'), 'lpimg://file/C:/Windows/win.ini']) {
    const r = await handle({ url: u });
    assert.equal(r.status, 400, u);
  }
  assert.deepEqual(stub.calls.netFetch, []);
});

test('handle: downloads an allowed image once, then serves it from the cache file', async () => {
  const url = 'https://cdn.cloudflare.steamstatic.com/steam/apps/570/header.jpg';
  let served = 0;
  stub.electron.net.impl = async (u) => {
    if (u === url) { served++; return { ...response(200, PNG, 'image/png'), headers: new Headers({ 'content-type': 'image/png' }) }; }
    if (u.startsWith('file:')) return new Response(fs.readFileSync(new URL(u)), { status: 200 });
    throw new Error('unexpected ' + u);
  };
  const r1 = await handle({ url: 'lpimg://steam/570/header.jpg' });
  assert.equal(r1.status, 200);
  assert.deepEqual(Buffer.from(await r1.arrayBuffer()), PNG);
  const r2 = await handle({ url: 'lpimg://steam/570/header.jpg' });
  assert.equal(r2.status, 200);
  assert.deepEqual(Buffer.from(await r2.arrayBuffer()), PNG);
  assert.equal(served, 1);
  // only file: reads of the cache folder were made locally
  for (const u of stub.calls.netFetch.filter((x) => x.startsWith('file:'))) assert.ok(path.resolve(new URL(u).pathname.slice(1)).startsWith(cacheDir), u);
});

test('handle: non-image responses are not cached or served', async () => {
  stub.electron.net.impl = async () => ({ ...response(200, '<html>', 'text/html'), headers: new Headers({ 'content-type': 'text/html' }) });
  const r = await handle({ url: 'lpimg://steam/571/header.jpg' });
  assert.notEqual(r.status, 200);
});
