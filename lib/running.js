// Detects which library games are running and records play sessions for non-Steam games.
//
// Cheap checks run every poll: Steam's registry flags and the PIDs of processes Launchpad
// spawned. The full process list (PowerShell/CIM, ~0.5 s) is only read while a non-Steam
// game is running or was launched recently, plus an occasional sweep to catch games
// started outside Launchpad.
const path = require('path');
const { execFile } = require('child_process');
const { regQuery, subkeys } = require('./registry');

const STEAM_KEY = 'HKEY_CURRENT_USER\\Software\\Valve\\Steam';
const PENDING_MS = 3 * 60 * 1000; // after a launch, look for the game's process this long
const SWEEP_EVERY = 8; // full process sweep every N polls when nothing is pending
const MIN_SESSION_MS = 10 * 1000;
const MAX_SESSIONS_KEPT = 200;

async function steamRunningAppIds() {
  const tree = await regQuery(STEAM_KEY, { recursive: true });
  const ids = new Set();
  const root = Object.entries(tree).find(([k]) => k.toLowerCase() === STEAM_KEY.toLowerCase());
  const rid = root && Number(root[1].RunningAppID);
  if (rid) ids.add(String(rid));
  for (const { name, values } of subkeys(tree, STEAM_KEY + '\\Apps')) if (Number(values.Running) === 1) ids.add(name);
  return ids;
}

function listProcessPaths() {
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const cmd = 'Get-CimInstance Win32_Process -Property ExecutablePath | ForEach-Object { $_.ExecutablePath } | Where-Object { $_ }';
  return new Promise((resolve) => {
    execFile(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err && !stdout) return resolve(null);
      resolve(String(stdout).split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter(Boolean));
    });
  });
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const norm = (p) => { try { return path.resolve(String(p)).toLowerCase(); } catch { return ''; } };

// A folder is only used for matching when it's specific enough (not a drive root,
// Program Files, Windows, ...), so unrelated processes can't make a game look "running".
function isSpecificDir(dir) {
  const d = norm(dir).replace(/\\+$/, '');
  if (!d || d.split('\\').filter(Boolean).length < 3) return false;
  const win = norm(process.env.SystemRoot || 'C:\\Windows');
  if (d === win || d.startsWith(win + '\\')) return false;
  return true;
}

// How each kind of game is recognised in the process list.
function matchersFor(g) {
  const exes = [];
  const dirs = [];
  if (g.exePath && /\.exe$/i.test(g.exePath)) exes.push(norm(g.exePath));
  if (['epic', 'gog', 'ubisoft'].includes(g.source) && g.installDir && isSpecificDir(g.installDir)) dirs.push(norm(g.installDir).replace(/\\+$/, '') + '\\');
  return { exes, dirs };
}

function createRunningMonitor({ getGames, loadData, saveData, send, onStop, interval = 4000 }) {
  let running = new Set();
  const tracked = new Map(); // id -> { pid, at }
  const sessions = new Map(); // id -> start ms (non-Steam games)
  let timer = null, busy = false, polls = 0, stopped = false;

  function record(id, start, end) {
    if (end - start < MIN_SESSION_MS) return null;
    const data = loadData();
    data.playtime = data.playtime && typeof data.playtime === 'object' ? data.playtime : {};
    const e = (data.playtime[id] ||= { seconds: 0, sessions: [] });
    e.seconds = (Number(e.seconds) || 0) + Math.round((end - start) / 1000);
    e.sessions = [...(Array.isArray(e.sessions) ? e.sessions : []), [start, end]].slice(-MAX_SESSIONS_KEPT);
    data.played = data.played || {};
    if (!(data.played[id] > end)) data.played[id] = end;
    saveData(data);
    return { id, playtime: Math.round(e.seconds / 60), lastPlayed: data.played[id] };
  }

  async function poll() {
    if (busy || stopped) return;
    busy = true;
    try {
      polls++;
      const games = [...getGames().values()];
      const now = Date.now();
      const next = new Set();

      const steamIds = await steamRunningAppIds();
      for (const g of games) if (g.source === 'steam' && steamIds.has(String(g.appid))) next.add(g.id);

      for (const [id, t] of tracked) {
        if (t.pid && pidAlive(t.pid)) next.add(id);
        else if (t.pid) t.pid = null;
        if (!t.pid && now - t.at > PENDING_MS) tracked.delete(id);
      }

      const others = games.filter((g) => g.source !== 'steam');
      const pending = others.some((g) => sessions.has(g.id) || tracked.has(g.id));
      if (others.length && (pending || polls % SWEEP_EVERY === 1)) {
        const procs = await listProcessPaths();
        if (procs) {
          const set = new Set(procs);
          for (const g of others) {
            const { exes, dirs } = matchersFor(g);
            if (exes.some((e) => set.has(e)) || (dirs.length && procs.some((p) => dirs.some((d) => p.startsWith(d))))) next.add(g.id);
          }
        } else {
          for (const id of sessions.keys()) next.add(id); // couldn't check: assume unchanged
        }
      }

      const byId = new Map(games.map((g) => [g.id, g]));
      for (const id of next) {
        const g = byId.get(id);
        if (g && g.source !== 'steam' && !sessions.has(id)) sessions.set(id, now);
      }
      const updates = [];
      for (const id of running) {
        if (next.has(id)) continue;
        tracked.delete(id);
        if (sessions.has(id)) {
          const u = record(id, sessions.get(id), now);
          sessions.delete(id);
          const g = byId.get(id);
          if (u && g) { g.playtime = u.playtime; g.lastPlayed = u.lastPlayed; }
          if (u) updates.push(u);
        }
        if (onStop) onStop(id, byId.get(id));
      }
      const changed = next.size !== running.size || [...next].some((id) => !running.has(id));
      running = next;
      if (changed) send('running', [...running]);
      for (const u of updates) send('gameUpdate', u);
    } catch {
      // never let detection break the app
    } finally {
      busy = false;
    }
  }

  return {
    start() {
      stopped = false;
      if (!timer) { timer = setInterval(poll, interval); poll(); }
    },
    stop() { stopped = true; clearInterval(timer); timer = null; },
    poll,
    // Call right after launching a game (pid of the spawned process, if any).
    launched(id, pid) {
      tracked.set(id, { pid: pid || null, at: Date.now() });
      setTimeout(poll, 1500);
    },
    running: () => [...running],
    // Save sessions that are still going (e.g. on quit). They restart on the next detection.
    flush() {
      const now = Date.now();
      for (const [id, start] of sessions) { record(id, start, now); sessions.set(id, now); }
    },
  };
}

module.exports = { createRunningMonitor, steamRunningAppIds, listProcessPaths, matchersFor, isSpecificDir };
