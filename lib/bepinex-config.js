// Read and edit BepInEx .cfg files (BepInEx\config\*.cfg) without disturbing anything else in them.
//
// BepInEx writes them like this:
//   ## Settings file was created by plugin Zombie Cure v1.2.0
//   ## Plugin GUID: com.example.zombiecure
//
//   [General]
//
//   ## How fast the cure spreads
//   # Setting type: Single
//   # Default value: 1.5
//   # Acceptable value range: From 0 to 10
//   Spread Speed = 1.5
//
// Saving only rewrites the "Key = value" lines that changed; comments, order, unknown lines
// and line endings stay as they were.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 2 * 1024 * 1024;
const NUMERIC = /^(u?int(16|32|64)?|s?byte|single|double|decimal|float)$/i;
const INTEGER = /^(u?int(16|32|64)?|s?byte)$/i;

function kindOf(type, acceptable, value) {
  const t = String(type || '').toLowerCase();
  if (t === 'boolean' || t === 'bool') return 'bool';
  if (acceptable && acceptable.length) return 'enum';
  if (NUMERIC.test(t)) return INTEGER.test(t) ? 'int' : 'number';
  if (!type && /^(true|false)$/i.test(value)) return 'bool';
  return 'text';
}

function parse(text) {
  const lines = String(text).replace(/^﻿/, '').split(/\r?\n/);
  const out = { plugin: null, version: null, guid: null, sections: [] };
  let section = null;
  let pending = { desc: [], meta: {} };
  const reset = () => { pending = { desc: [], meta: {} }; };

  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    if (line.startsWith('##')) {
      const body = line.replace(/^##\s?/, '');
      let m;
      if (!section && (m = body.match(/^Settings file was created by plugin (.+?)(?: v(\S+))?$/i))) { out.plugin = m[1]; out.version = m[2] || null; return; }
      if (!section && (m = body.match(/^Plugin GUID:\s*(.+)$/i))) { out.guid = m[1]; return; }
      pending.desc.push(body);
      return;
    }
    if (line.startsWith('#') || line.startsWith(';')) {
      const body = line.replace(/^[#;]\s?/, '');
      const m = body.match(/^(Setting type|Default value|Acceptable values|Acceptable value range):\s?(.*)$/i);
      if (m) pending.meta[m[1].toLowerCase()] = m[2];
      else if (/^Multiple values can be set/i.test(body)) pending.meta.flags = true;
      return;
    }
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) {
      section = { name: sec[1].trim(), entries: [] };
      out.sections.push(section);
      reset();
      return;
    }
    const eq = raw.indexOf('=');
    if (eq > 0) {
      if (!section) { section = { name: '', entries: [] }; out.sections.push(section); }
      const key = raw.slice(0, eq).trim();
      const value = raw.slice(eq + 1).trim();
      const meta = pending.meta;
      const acceptable = meta['acceptable values'] ? meta['acceptable values'].split(',').map((s) => s.trim()).filter(Boolean) : null;
      let range = null;
      const rm = (meta['acceptable value range'] || '').match(/From\s+(\S+)\s+to\s+(\S+)/i);
      if (rm && Number.isFinite(+rm[1]) && Number.isFinite(+rm[2])) range = { min: +rm[1], max: +rm[2] };
      const hasDefault = Object.prototype.hasOwnProperty.call(meta, 'default value');
      section.entries.push({
        key,
        value,
        line: i,
        type: meta['setting type'] || null,
        kind: kindOf(meta['setting type'], meta.flags ? null : acceptable, value),
        flags: !!meta.flags,
        default: hasDefault ? meta['default value'] : null,
        description: pending.desc.join('\n'),
        acceptable,
        range,
      });
      reset();
    }
  });
  return out;
}

// changes: [{ section, key, value }]. Returns the new text.
function applyChanges(text, changes) {
  const src = String(text);
  const bom = src.startsWith('﻿') ? '﻿' : '';
  const eol = /\r\n/.test(src) ? '\r\n' : '\n';
  const lines = src.slice(bom.length).split(/\r?\n/);
  const parsed = parse(src);
  const find = (s, k) => {
    const sec = parsed.sections.find((x) => x.name === s);
    return sec && sec.entries.find((e) => e.key === k);
  };
  for (const c of changes || []) {
    const value = String(c && c.value != null ? c.value : '');
    if (/[\r\n]/.test(value)) throw new Error(`“${c.key}” can’t contain line breaks.`);
    const entry = find(String(c.section ?? ''), String(c.key ?? ''));
    if (!entry) throw new Error(`Setting “${c.key}” wasn’t found in the file. Reload and try again.`);
    lines[entry.line] = `${entry.key} = ${value}`;
  }
  return bom + lines.join(eol);
}

// ---------- files on disk ----------
function configDir(gameDir) {
  return path.join(gameDir, 'BepInEx', 'config');
}

function resolveFile(gameDir, rel) {
  const dir = path.resolve(configDir(gameDir));
  const file = path.resolve(dir, String(rel || ''));
  const inside = file.toLowerCase().startsWith(dir.toLowerCase() + path.sep);
  if (!inside || !/\.cfg$/i.test(file)) throw new Error('That isn’t a config file in BepInEx\\config.');
  return file;
}

const stamp = (st) => `${st.size}:${Math.round(st.mtimeMs)}`;

function listFiles(gameDir) {
  const dir = configDir(gameDir);
  const out = [];
  const walk = (p, depth) => {
    let entries;
    try { entries = fs.readdirSync(p, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= 300) return;
      const full = path.join(p, e.name);
      if (e.isDirectory() && depth < 3) walk(full, depth + 1);
      else if (e.isFile() && /\.cfg$/i.test(e.name)) {
        let st;
        try { st = fs.statSync(full); } catch { continue; }
        let info = { plugin: null, version: null, guid: null, settings: 0 };
        if (st.size <= MAX_BYTES) {
          try {
            const p2 = parse(fs.readFileSync(full, 'utf8'));
            info = { plugin: p2.plugin, version: p2.version, guid: p2.guid, settings: p2.sections.reduce((n, s) => n + s.entries.length, 0) };
          } catch {}
        }
        const rel = path.relative(dir, full);
        const core = /^BepInEx\.cfg$/i.test(rel);
        out.push({
          rel,
          name: core ? 'BepInEx' : info.plugin || rel.replace(/\.cfg$/i, ''),
          core,
          ...info,
          size: st.size,
          mtime: st.mtimeMs,
        });
      }
    }
  };
  walk(dir, 0);
  // plugin configs first, BepInEx's own settings last
  return out.sort((a, b) => (a.core - b.core) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

function readFile(gameDir, rel) {
  const file = resolveFile(gameDir, rel);
  let st;
  try { st = fs.statSync(file); } catch { throw new Error('That config file no longer exists.'); }
  if (st.size > MAX_BYTES) throw new Error('That config file is too large to edit here.');
  const text = fs.readFileSync(file, 'utf8');
  return { rel, text, stamp: stamp(st), ...parse(text) };
}

function writeAtomic(file, text) {
  const tmp = `${file}.launchpad-tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  try { fs.renameSync(tmp, file); }
  catch (e) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; }
}

// opts: { changes } to change values, or { text } to replace the whole file. expect = the stamp the UI loaded.
function saveFile(gameDir, rel, opts, expect) {
  const file = resolveFile(gameDir, rel);
  let st;
  try { st = fs.statSync(file); } catch { throw new Error('That config file no longer exists.'); }
  if (expect && stamp(st) !== expect)
    throw new Error('This file changed on disk since you opened it (the game may have rewritten it). Reload to see the latest, then make your change again.');
  const cur = fs.readFileSync(file, 'utf8');
  let next;
  if (opts && typeof opts.text === 'string') {
    if (opts.text.length > MAX_BYTES) throw new Error('That’s too much text for a config file.');
    const eol = /\r\n/.test(cur) ? '\r\n' : '\n';
    next = opts.text.replace(/\r?\n/g, eol);
  } else next = applyChanges(cur, opts && opts.changes);
  if (next !== cur) writeAtomic(file, next);
  return readFile(gameDir, rel);
}

module.exports = { parse, applyChanges, listFiles, readFile, saveFile, resolveFile };
