// Play history for every game source, Steam included:
//   data.activity = [[gameId, startMs, endMs], ...] in the order the sessions ended.
// lib/running.js appends to it. Play time totals don't come from here: non-Steam games keep
// theirs in data.playtime, and Steam reports its own.
const { isId } = require('./ipc-guards');

const MAX_ENTRIES = 3000;
const MAX_AGE_MS = 400 * 864e5;

const isTime = (v) => Number.isFinite(v) && v > 0;
// Entries may carry extra fields from a newer version; only the first three are read.
const isSession = (s) => Array.isArray(s) && s.length >= 3 && isId(s[0]) && isTime(s[1]) && isTime(s[2]) && s[2] >= s[1];

// Adds finished sessions ([gameId, start, end] each) and keeps the newest MAX_ENTRIES that
// ended within MAX_AGE_MS. Malformed entries already in the log are dropped.
function append(data, sessions, now = Date.now()) {
  const cutoff = now - MAX_AGE_MS;
  const log = [...(Array.isArray(data.activity) ? data.activity : []), ...sessions];
  data.activity = log.filter((s) => isSession(s) && s[2] >= cutoff).slice(-MAX_ENTRIES);
}

// Finished sessions sorted by start, including ones recorded before the log existed
// (data.playtime[id].sessions, non-Steam games only; the same session in both counts once).
// With sinceMs, only sessions that ended at or after it are returned. `since` is the earliest
// start in the whole history, so the caller knows how far back it goes.
function query(data, sinceMs) {
  const sessions = [];
  const seen = new Set();
  const add = (s) => {
    if (!isSession(s)) return;
    const key = `${s[0]}\n${s[1]}`;
    if (seen.has(key)) return;
    seen.add(key);
    sessions.push([s[0], s[1], s[2]]);
  };
  if (Array.isArray(data.activity)) data.activity.forEach(add);
  const playtime = data.playtime && typeof data.playtime === 'object' ? data.playtime : {};
  for (const [id, p] of Object.entries(playtime)) {
    if (p && Array.isArray(p.sessions)) for (const s of p.sessions) if (Array.isArray(s)) add([id, s[0], s[1]]);
  }
  sessions.sort((a, b) => a[1] - b[1] || a[2] - b[2]);
  return {
    sessions: isTime(sinceMs) ? sessions.filter((s) => s[2] >= sinceMs) : sessions,
    since: sessions.length ? sessions[0][1] : null,
  };
}

module.exports = { append, query, MAX_ENTRIES, MAX_AGE_MS };
