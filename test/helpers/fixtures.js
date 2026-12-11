// Builders for test fixtures: temp folders, binary VDF, zip files, fake fetch responses.
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const made = [];
process.on('exit', () => { for (const d of made) try { fs.rmSync(d, { recursive: true, force: true }); } catch {} });
function tmpDir(name = 'fx') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `launchpad-${name}-`));
  made.push(d);
  return d;
}

// Writes { 'a/b.txt': 'text' | Buffer } under dir.
function writeTree(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}

// Binary KeyValues: objects -> maps, strings -> 0x01, integers -> 0x02 (int32).
function binaryVdf(obj) {
  const parts = [];
  const cstr = (s) => Buffer.concat([Buffer.from(String(s), 'utf8'), Buffer.from([0])]);
  const map = (o) => {
    for (const [k, v] of Object.entries(o)) {
      if (v && typeof v === 'object') { parts.push(Buffer.from([0x00]), cstr(k)); map(v); parts.push(Buffer.from([0x08])); }
      else if (typeof v === 'number') { const b = Buffer.alloc(4); b.writeInt32LE(v | 0); parts.push(Buffer.from([0x02]), cstr(k), b); }
      else parts.push(Buffer.from([0x01]), cstr(k), cstr(v));
    }
  };
  map(obj);
  parts.push(Buffer.from([0x08]));
  return Buffer.concat(parts);
}

// Minimal zip writer (stored, no compression). entries: { name: Buffer|string } — names are
// written exactly as given, so tests can build archives with "../" entries.
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const isDir = name.endsWith('/');
    const data = isDir ? Buffer.alloc(0) : Buffer.from(content);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data) >>> 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameBuf.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36); ch.writeUInt32LE(isDir ? 0x10 : 0, 38); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  const count = Object.keys(entries).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// A fetch() replacement serving a URL -> body map. Records every URL asked for.
function fakeFetch(routes) {
  const seen = [];
  const fn = async (url) => {
    url = String(url);
    seen.push(url);
    const r = typeof routes === 'function' ? await routes(url) : routes[url];
    if (r === undefined) return response(404, 'not found');
    if (r instanceof Error) throw r;
    if (r && r.__status) return response(r.__status, r.body || '');
    return response(200, r);
  };
  fn.seen = seen;
  return fn;
}

function response(status, body, type = 'application/octet-stream') {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map([['content-type', type]]),
    text: async () => buf.toString('utf8'),
    json: async () => JSON.parse(buf.toString('utf8')),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
  };
}

module.exports = { tmpDir, writeTree, binaryVdf, makeZip, fakeFetch, response };
