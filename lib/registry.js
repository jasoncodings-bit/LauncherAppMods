// Read-only registry access through reg.exe (no native modules needed).
const { execFile } = require('child_process');
const path = require('path');

const REG = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');

// Parses `reg query <key> [/s]` output into { '<full key path>': { valueName: value } }.
// Key paths keep their original case; subkeys() matches them case-insensitively.
function parseRegOutput(text) {
  const out = {};
  let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    if (!raw.trim()) continue;
    if (/^HKEY_/i.test(raw)) { cur = out[raw.trim()] = {}; continue; }
    const m = raw.match(/^ {4}(.*?) {4}(REG_[A-Z_]+)(?: {4}(.*))?$/);
    if (!m || !cur) continue;
    const [, name, type, val = ''] = m;
    let v = val.trimEnd();
    if (type === 'REG_DWORD' || type === 'REG_QWORD') v = Number(BigInt(v || '0'));
    cur[name === '(Default)' ? '' : name] = v;
  }
  return out;
}

function regQuery(key, { recursive = false, timeout = 5000 } = {}) {
  return new Promise((resolve) => {
    const args = ['query', key];
    if (recursive) args.push('/s');
    execFile(REG, args, { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err && !stdout) return resolve({});
      try { resolve(parseRegOutput(stdout)); } catch { resolve({}); }
    });
  });
}

// Children of `parent` in a parseRegOutput() result: [{ name, path, values }]
function subkeys(tree, parent) {
  const pre = parent.toLowerCase().replace(/\\+$/, '') + '\\';
  const res = [];
  for (const [k, values] of Object.entries(tree)) {
    if (!k.toLowerCase().startsWith(pre)) continue;
    const rest = k.slice(pre.length);
    if (!rest || rest.includes('\\')) continue;
    res.push({ name: rest, path: k, values });
  }
  return res;
}

module.exports = { parseRegOutput, regQuery, subkeys };
