// Other stores: GOG Galaxy and Ubisoft Connect (registry based). Both return [] when absent.
const fs = require('fs');
const path = require('path');
const { regQuery, subkeys } = require('./registry');
const { normExe, unquote } = require('./steam-extras');

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const val = (values, name) => {
  if (!values) return '';
  if (name in values) return values[name];
  const k = Object.keys(values).find((x) => x.toLowerCase() === name.toLowerCase());
  return k ? values[k] : '';
};

// Splits a command line like `"C:\x\game.exe" -a -b` into [exe, args].
function splitCommand(cmd) {
  const s = String(cmd || '').trim();
  const m = s.match(/^"([^"]+)"\s*(.*)$/) || s.match(/^(\S+\.exe)\s*(.*)$/i);
  return m ? [m[1], m[2].trim()] : [s, ''];
}

// Turns GOG registry entries (parseRegOutput() trees) into games.
async function gogGamesFromTrees(trees, skipExes, deps) {
  const seen = new Set(skipExes || []);
  const byId = new Map();
  for (const { tree, root } of trees) {
    for (const { name: gid, values } of subkeys(tree, root)) {
      if (byId.has(gid)) continue;
      const name = String(val(values, 'gameName') || val(values, 'GAMENAME') || '').trim();
      if (!name) continue;
      if (String(val(values, 'dependsOn') || '').trim()) continue; // DLC
      const dir = unquote(val(values, 'path'));
      let exe = unquote(val(values, 'exe'));
      let args = String(val(values, 'launchParam') || '').trim();
      if (!exe && val(values, 'exeFile') && dir) exe = path.join(dir, unquote(val(values, 'exeFile')));
      if (!exe && val(values, 'launchCommand')) [exe, args] = splitCommand(val(values, 'launchCommand'));
      if (!exe) continue;
      const key = normExe(exe);
      if (seen.has(key)) continue;
      seen.add(key);
      const workDir = unquote(val(values, 'workingDir')) || dir || path.dirname(exe);
      const exeExists = isFile(exe);
      byId.set(gid, {
        id: `gog:${gid}`,
        source: 'gog',
        gogId: gid,
        name,
        exePath: exe,
        args,
        workDir: isDir(workDir) ? workDir : '',
        installDir: dir && isDir(dir) ? dir : path.dirname(exe),
        size: 0,
        lastPlayed: 0,
        missing: !exeExists,
        icon: exeExists ? await deps.iconFor(exe) : null,
        art: {},
      });
    }
  }
  return [...byId.values()];
}

const GOG_ROOTS = ['HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\GOG.com\\Games', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\GOG.com\\Games'];

async function scanGog(skipExes, deps) {
  try {
    const trees = await Promise.all(GOG_ROOTS.map(async (root) => ({ root, tree: await regQuery(root, { recursive: true }) })));
    return await gogGamesFromTrees(trees, skipExes, deps);
  } catch { return []; }
}

// ---------- Ubisoft Connect ----------
const UBI_INSTALLS = 'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs';
const UNINSTALL = 'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall';

function ubisoftGamesFromTrees(installs, uninstall) {
  const out = [];
  for (const { name: uid, values } of subkeys(installs, UBI_INSTALLS)) {
    if (!/^\d+$/.test(uid)) continue;
    const dir = path.normalize(unquote(val(values, 'InstallDir')).replace(/\//g, '\\')).replace(/\\+$/, '');
    if (!dir || dir === '.' || !isDir(dir)) continue;
    const un = Object.entries(uninstall).find(([k]) => k.toLowerCase().endsWith(`\\uplay install ${uid}`));
    const name = String((un && val(un[1], 'DisplayName')) || path.basename(dir)).trim();
    out.push({
      id: `ubisoft:${uid}`,
      source: 'ubisoft',
      name,
      installDir: dir,
      size: 0,
      lastPlayed: 0,
      launchUrl: `uplay://launch/${uid}/0`,
      icon: null,
      art: {},
    });
  }
  return out;
}

async function scanUbisoft(deps) {
  try {
    const installs = await regQuery(UBI_INSTALLS, { recursive: true });
    if (!Object.keys(installs).length) return [];
    const uninstall = await regQuery(UNINSTALL, { recursive: true });
    const games = ubisoftGamesFromTrees(installs, uninstall);
    for (const g of games) {
      const unKey = Object.entries(uninstall).find(([k]) => k.toLowerCase().endsWith(`\\uplay install ${g.id.slice(8)}`));
      const iconPath = unKey ? unquote(String(val(unKey[1], 'DisplayIcon')).replace(/,\s*-?\d+$/, '')) : '';
      if (iconPath && isFile(iconPath)) g.icon = await deps.iconFor(iconPath);
    }
    return games;
  } catch { return []; }
}

module.exports = { splitCommand, gogGamesFromTrees, scanGog, ubisoftGamesFromTrees, scanUbisoft, GOG_ROOTS, UBI_INSTALLS, UNINSTALL };
