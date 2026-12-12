// Glue between main.js and the library features in lib/: extra sources (Steam shortcuts,
// GOG, Ubisoft), playtime, and running detection. main.js calls init() once, then
// scan()/decorate() from scanAll(), launched() from launch(), and start() when the window exists.
const steamx = require('./steam-extras');
const stores = require('./stores');
const { createRunningMonitor } = require('./running');

let deps = null;
let monitor = null;
let steamPlaytime = new Map();

function init(d) {
  deps = d; // { getSteamPath, parseVdf, iconFor, fileUrl, loadData, saveData, getLibrary, getWin }
  monitor = createRunningMonitor({
    getGames: () => deps.getLibrary(),
    loadData: deps.loadData,
    saveData: deps.saveData,
    send,
    onStop: (id, g) => { if (g && g.source === 'steam') refreshSteamPlaytimeSoon(g); },
  });
}

function send(channel, ...args) {
  const w = deps && deps.getWin();
  if (w && !w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(channel, ...args);
}

const steamUser = () => {
  const steam = deps.getSteamPath();
  return steam ? { steam, user: steamx.getActiveSteamUser(steam, deps.parseVdf) } : { steam: null, user: null };
};

// Extra games from other sources. `games` = what main.js already found (to skip duplicates).
async function scan(data, games) {
  const skip = new Set(games.filter((g) => g.exePath).map((g) => steamx.normExe(g.exePath)));
  const helpers = { iconFor: deps.iconFor, fileUrl: deps.fileUrl };
  const { steam, user } = steamUser();
  const safe = (p) => p.catch(() => []);
  const [shortcuts, gog, ubisoft] = await Promise.all([
    safe(steamx.scanSteamShortcuts(steam, user && user.accountId, skip, helpers)),
    safe(stores.scanGog(skip, helpers)),
    safe(stores.scanUbisoft(helpers)),
  ]);
  // GOG/Ubisoft games also added to Steam as shortcuts: keep the store entry.
  const storeExes = new Set(gog.map((g) => steamx.normExe(g.exePath)));
  return [...gog, ...ubisoft, ...shortcuts.filter((s) => !storeExes.has(steamx.normExe(s.exePath)))];
}

// Adds `playtime` (minutes) to every game and folds recorded sessions into lastPlayed.
function decorate(games, data) {
  try {
    const { steam, user } = steamUser();
    steamPlaytime = user ? steamx.readSteamPlaytime(steam, user.accountId, deps.parseVdf) : new Map();
  } catch { steamPlaytime = new Map(); }
  const recorded = (data && data.playtime) || {};
  for (const g of games) {
    let minutes = 0;
    if (g.source === 'steam') {
      const p = steamPlaytime.get(String(g.appid));
      if (p) {
        minutes = p.playtime;
        if (p.lastPlayed > (g.lastPlayed || 0)) g.lastPlayed = p.lastPlayed;
      }
    }
    const r = recorded[g.id];
    if (r && Number(r.seconds) > 0) minutes += Math.round(Number(r.seconds) / 60);
    g.playtime = minutes;
  }
  return games;
}

function refreshSteamPlaytimeSoon(g) {
  // Steam writes localconfig.vdf a few seconds after a game exits.
  for (const delay of [5000, 20000]) {
    setTimeout(() => {
      try {
        const { steam, user } = steamUser();
        if (!user) return;
        const p = steamx.readSteamPlaytime(steam, user.accountId, deps.parseVdf).get(String(g.appid));
        if (!p) return;
        const lib = deps.getLibrary().get(g.id);
        const target = lib || g;
        const lastPlayed = Math.max(target.lastPlayed || 0, p.lastPlayed);
        if (target.playtime === p.playtime && target.lastPlayed === lastPlayed) return;
        target.playtime = p.playtime;
        target.lastPlayed = lastPlayed;
        send('gameUpdate', { id: g.id, playtime: p.playtime, lastPlayed });
      } catch {}
    }, delay);
  }
}

module.exports = {
  init,
  scan,
  decorate,
  start: () => monitor && monitor.start(),
  launched: (id, pid) => monitor && monitor.launched(id, pid),
  running: () => (monitor ? monitor.running() : []),
  runningDetails: () => (monitor ? monitor.runningDetails() : []),
  flush: () => monitor && monitor.flush(),
};
