// Safe JSON store behind loadData()/saveData().
//  - Atomic writes: temp file + fsync + rename; the previous good file is kept as <file>.bak.
//  - Recovery: a corrupt/empty file is copied aside (<name>.corrupt-<time>.json) and the .bak is loaded instead.
//  - Serialized: the data lives in memory; saves update it at once and are written to disk once per tick.
//  - No lost updates: callers do `d = loadData(); …await…; saveData(d)`. If someone else saved in between,
//    only the parts *this* caller changed (compared with what it loaded) are applied on top of the latest data.
const fs = require('fs');
const path = require('path');
const log = require('./log');

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let tmpSeq = 0;
const tmpName = (file) => `${file}.${process.pid}.${++tmpSeq}.tmp`;

// Windows can refuse a rename for a moment while antivirus or the indexer has the file open.
function renameRetrySync(from, to) {
  for (let i = 0; ; i++) {
    try { return fs.renameSync(from, to); } catch (e) {
      if (i >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      sleepSync(15 * (i + 1));
    }
  }
}
async function renameRetry(from, to) {
  for (let i = 0; ; i++) {
    try { return await fs.promises.rename(from, to); } catch (e) {
      if (i >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      await sleep(15 * (i + 1));
    }
  }
}

function writeFileAtomicSync(file, data, { fsync = true } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = tmpName(file);
  try {
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, data);
      if (fsync) fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    renameRetrySync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
}

async function writeFileAtomic(file, data) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = tmpName(file);
  try {
    await fs.promises.writeFile(tmp, data);
    await renameRetry(tmp, file);
  } catch (e) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

// ---------- three-way merge (base = what the caller loaded, mine = what it saves, theirs = latest) ----------
const json = (v) => JSON.stringify(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const eq = (a, b) => a === b || json(a) === json(b);

function mergeArray(base, mine, theirs) {
  if (!Array.isArray(base) || !Array.isArray(theirs)) return mine;
  const prim = (a) => a.every((x) => x === null || typeof x !== 'object');
  if (prim(base) && prim(mine) && prim(theirs)) {
    const b = new Set(base), m = new Set(mine);
    const removed = base.filter((x) => !m.has(x));
    const added = mine.filter((x) => !b.has(x));
    if (!removed.length && !added.length) return mine; // only reordered: the caller's order wins
    const out = theirs.filter((x) => !removed.includes(x));
    for (const x of added) if (!out.includes(x)) out.push(x);
    return out;
  }
  const keyed = (a) => a.every((x) => isObj(x) && x.id != null);
  if (keyed(base) && keyed(mine) && keyed(theirs)) {
    const b = new Map(base.map((x) => [x.id, x]));
    const m = new Map(mine.map((x) => [x.id, x]));
    const out = theirs.filter((x) => !(b.has(x.id) && !m.has(x.id))).map((x) => (m.has(x.id) && !eq(b.get(x.id), m.get(x.id)) ? m.get(x.id) : x));
    for (const x of mine) if (!b.has(x.id) && !out.some((y) => y.id === x.id)) out.push(x);
    return out;
  }
  return mine;
}

function merge3(base, mine, theirs) {
  const out = { ...theirs };
  for (const k of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    if (eq(base[k], mine[k])) continue; // caller didn't touch it: keep the latest
    if (!(k in mine)) { delete out[k]; continue; }
    const b = base[k], m = mine[k], t = theirs[k];
    if (isObj(b) && isObj(m) && isObj(t)) {
      const o = { ...t };
      for (const s of new Set([...Object.keys(b), ...Object.keys(m)])) {
        if (eq(b[s], m[s])) continue;
        if (s in m) o[s] = m[s]; else delete o[s];
      }
      out[k] = o;
    } else if (Array.isArray(m)) {
      out[k] = mergeArray(b, m, t);
    } else {
      out[k] = m;
    }
  }
  return out;
}

// ---------- store ----------
function create(fileFn, normalize = (d) => d, defaults = () => ({})) {
  let current = null; // latest data (never mutated; replaced on save)
  let mainOk = false; // the file on disk is known-good (safe to copy to .bak)
  let stamp = null; // mtime+size of the file as we last read/wrote it
  let dirty = false;
  let scheduled = false;
  const bases = new WeakMap(); // object handed out by load() -> snapshot it was cloned from
  const api = { version: 0, recovered: null };

  const file = () => fileFn();
  const bak = () => file() + '.bak';
  const statStamp = (p) => { try { const s = fs.statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return null; } };

  function readJson(p) {
    let text;
    try { text = fs.readFileSync(p, 'utf8'); } catch (e) { return { ok: false, missing: e.code === 'ENOENT', reason: e.code || e.message }; }
    if (!text.trim()) return { ok: false, reason: 'empty file' };
    try {
      const d = JSON.parse(text.replace(/^﻿/, ''));
      if (!isObj(d)) return { ok: false, reason: 'not an object' };
      return { ok: true, data: d };
    } catch (e) {
      return { ok: false, reason: e.message };
    }
  }

  function keepCorruptCopy(p) {
    try {
      const dir = path.dirname(p);
      const base = path.basename(p, '.json');
      fs.copyFileSync(p, path.join(dir, `${base}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}.json`));
      const old = fs.readdirSync(dir).filter((f) => f.startsWith(`${base}.corrupt-`)).sort();
      for (const f of old.slice(0, -3)) fs.rmSync(path.join(dir, f), { force: true });
    } catch {}
  }

  function readFromDisk() {
    const main = readJson(file());
    if (main.ok) { mainOk = true; api.recovered = null; return main.data; }
    mainOk = false;
    const b = readJson(bak());
    if (main.missing && b.missing) return null; // first run
    if (!main.missing) { log.error(`data file unreadable (${main.reason}); trying backup`); keepCorruptCopy(file()); }
    else log.warn('data file missing; trying backup');
    if (b.ok) {
      log.warn('restored data from backup', bak());
      api.recovered = 'backup';
      dirty = true; // write the recovered data back as the main file
      schedule();
      return b.data;
    }
    log.error(`backup unusable too (${b.reason}); starting with defaults`);
    api.recovered = 'defaults';
    return null;
  }

  function ensure() {
    // re-read if the file was changed outside this process (e.g. a second instance)
    if (current && !dirty && stamp !== null && statStamp(file()) !== stamp) current = null;
    if (!current) {
      const d = readFromDisk();
      current = normalize(d || defaults());
      stamp = statStamp(file());
    }
    return current;
  }

  function flushSync() {
    if (!dirty || !current) return;
    dirty = false;
    const f = file();
    try {
      const text = JSON.stringify(current, null, 2);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      if (mainOk) { try { fs.copyFileSync(f, bak()); } catch (e) { if (e.code !== 'ENOENT') log.warn('backup copy failed', e); } }
      writeFileAtomicSync(f, text);
      mainOk = true;
      stamp = statStamp(f);
    } catch (e) {
      log.error('saving data failed', e);
      dirty = true;
      setTimeout(schedule, 1000); // try again shortly
    }
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setImmediate(() => { scheduled = false; flushSync(); });
  }

  api.load = () => {
    const snap = ensure();
    const copy = structuredClone(snap);
    bases.set(copy, snap);
    return copy;
  };

  api.save = (d) => {
    if (!isObj(d)) throw new TypeError('saveData expects an object');
    const latest = ensure();
    const base = bases.get(d);
    // base === latest: nothing changed since this object was loaded (the usual case), take it as is.
    // Otherwise apply only what this caller changed relative to its base onto the latest data.
    const next = base && base !== latest ? merge3(base, d, latest) : d;
    // normalized, so a partial object (e.g. Settings → Reset saving just { mods }) still leaves
    // every key callers rely on (settings, custom, played, …) in place
    current = normalize(structuredClone(next));
    api.version++;
    // a later save of the same object only applies what the caller changed after this point
    bases.set(d, next === d ? current : structuredClone(d));
    dirty = true;
    schedule();
  };

  api.flushSync = flushSync;
  process.on('exit', flushSync);
  try { require('electron').app.on('will-quit', flushSync); } catch {}
  return api;
}

module.exports = { create, writeFileAtomic, writeFileAtomicSync, merge3 };
