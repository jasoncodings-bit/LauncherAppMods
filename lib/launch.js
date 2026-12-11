// Starting a game. Steam games go through steam://, store games through their launcher's
// URL scheme, everything else is spawned directly (no shell, so arguments can't inject
// commands) or handed to Windows for shortcuts/scripts.
const fs = require('fs');
const path = require('path');

const LAUNCH_SCHEMES = /^(com\.epicgames\.launcher|uplay):\/\//i;

// Windows-style argument splitting: whitespace separates, double quotes group (and can
// appear mid-argument: -path="C:\My Games" -> -path=C:\My Games).
function splitArgs(s) {
  const out = [];
  let cur = '';
  let quoted = false;
  let has = false;
  for (const ch of String(s || '')) {
    if (ch === '"') { quoted = !quoted; has = true; continue; }
    if (!quoted && /\s/.test(ch)) {
      if (has) { out.push(cur); cur = ''; has = false; }
      continue;
    }
    cur += ch;
    has = true;
  }
  if (has) out.push(cur);
  return out;
}

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/**
 * Starts g. deps: { shell: { openExternal, openPath }, spawn, launched(id, pid?) }.
 * Resolves to { ok: true } or { ok: false, error }.
 */
async function launchGame(g, deps) {
  try {
    if (g.source === 'steam') {
      if (!/^\d+$/.test(String(g.appid))) return { ok: false, error: 'Invalid Steam app id' };
      await deps.shell.openExternal(`steam://rungameid/${g.appid}`);
      return { ok: true };
    }
    if (g.launchUrl) { // Epic, Ubisoft
      if (!LAUNCH_SCHEMES.test(String(g.launchUrl))) return { ok: false, error: 'Unsupported launch link' };
      await deps.shell.openExternal(g.launchUrl);
      deps.launched(g.id);
      return { ok: true };
    }
    const exe = typeof g.exePath === 'string' ? g.exePath : '';
    if (!exe || !path.isAbsolute(exe) || !isFile(exe)) return { ok: false, error: 'File no longer exists' };
    if (path.extname(exe).toLowerCase() === '.exe') {
      const child = deps.spawn(exe, splitArgs(g.args), {
        cwd: g.workDir && isDir(g.workDir) ? g.workDir : path.dirname(exe),
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      // e.g. games that need admin rights: let Windows handle it (shows UAC)
      child.on('error', () => { Promise.resolve(deps.shell.openPath(exe)).catch(() => {}); });
      child.unref();
      deps.launched(g.id, child.pid);
    } else {
      const err = await deps.shell.openPath(exe);
      if (err) return { ok: false, error: err };
      deps.launched(g.id);
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

module.exports = { splitArgs, launchGame, LAUNCH_SCHEMES };
