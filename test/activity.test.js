const test = require('node:test');
const assert = require('node:assert/strict');
const activity = require('../lib/activity');
const { createRunningMonitor } = require('../lib/running');

const DAY = 864e5;

// A running monitor with a fake clock, fake Steam registry and fake process list.
function setup(games) {
  const state = { t: 1_700_000_000_000, steam: new Set(), procs: [] };
  let data = {};
  const sent = [];
  const monitor = createRunningMonitor({
    getGames: () => new Map(games.map((g) => [g.id, g])),
    loadData: () => structuredClone(data),
    saveData: (d) => { data = d; },
    send: (...a) => sent.push(a),
    now: () => state.t,
    steamRunning: async () => state.steam,
    listProcesses: async () => state.procs,
  });
  return { state, monitor, sent, data: () => data };
}

const STEAM = { id: 'steam:440', source: 'steam', appid: 440, name: 'TF2' };
const CUSTOM = { id: 'custom:a', source: 'custom', name: 'Indie', exePath: 'C:\\Games\\Indie\\indie.exe' };

test('Steam sessions go into the activity log but not into playtime', async () => {
  const { state, monitor, sent, data } = setup([STEAM]);
  state.steam = new Set(['440']);
  await monitor.poll();
  const start = state.t;
  assert.deepEqual(monitor.runningDetails(), [{ id: 'steam:440', since: start }]);
  assert.deepEqual(sent.at(-1), ['running', ['steam:440'], [{ id: 'steam:440', since: start }]]);
  state.t += 30 * 60 * 1000;
  state.steam = new Set();
  await monitor.poll();
  assert.deepEqual(data().activity, [['steam:440', start, state.t]]);
  assert.equal(data().playtime, undefined);
  assert.deepEqual(sent.at(-1), ['running', [], []]);
});

test('non-Steam sessions go into the activity log and playtime', async () => {
  const { state, monitor, sent, data } = setup([CUSTOM]);
  state.procs = ['c:\\games\\indie\\indie.exe'];
  await monitor.poll();
  const start = state.t;
  assert.deepEqual(monitor.running(), ['custom:a']);
  state.t += 60 * 60 * 1000;
  state.procs = [];
  await monitor.poll();
  assert.deepEqual(data().activity, [['custom:a', start, state.t]]);
  assert.equal(data().playtime['custom:a'].seconds, 3600);
  assert.deepEqual(data().playtime['custom:a'].sessions, [[start, state.t]]);
  assert.equal(data().played['custom:a'], state.t);
  assert.deepEqual(sent.find((s) => s[0] === 'gameUpdate'), ['gameUpdate', { id: 'custom:a', playtime: 60, lastPlayed: state.t }]);
});

test('sessions shorter than 10 s are not recorded', async () => {
  const { state, monitor, data } = setup([STEAM]);
  state.steam = new Set(['440']);
  await monitor.poll();
  state.t += 5000;
  state.steam = new Set();
  await monitor.poll();
  assert.equal(data().activity, undefined);
});

test('flush records ongoing sessions and restarts them from now', async () => {
  const { state, monitor, data } = setup([STEAM, CUSTOM]);
  state.steam = new Set(['440']);
  state.procs = ['c:\\games\\indie\\indie.exe'];
  await monitor.poll();
  const start = state.t;
  state.t += 20 * 60 * 1000;
  const mid = state.t;
  monitor.flush();
  assert.deepEqual(data().activity, [['steam:440', start, mid], ['custom:a', start, mid]]);
  assert.equal(data().playtime['custom:a'].seconds, 1200);
  assert.deepEqual(monitor.runningDetails().map((d) => d.since), [mid, mid]);
  state.t += 10 * 60 * 1000;
  state.steam = new Set();
  state.procs = [];
  await monitor.poll();
  assert.equal(data().activity.length, 4);
  assert.equal(data().playtime['custom:a'].seconds, 1800, 'flushed time is not counted twice');
});

test('append caps the log, drops old and malformed entries', () => {
  const now = 1_700_000_000_000;
  const data = { activity: [['old', now - 500 * DAY, now - 401 * DAY], 'junk', ['x', 5, 1], [42, 1, 2], ['keep', now - 2 * DAY, now - DAY]] };
  activity.append(data, [['new', now - 1000, now]], now);
  assert.deepEqual(data.activity, [['keep', now - 2 * DAY, now - DAY], ['new', now - 1000, now]]);

  const many = Array.from({ length: activity.MAX_ENTRIES + 50 }, (_, i) => [`g${i}`, now - 2000 + i, now - 1000 + i]);
  const big = {};
  activity.append(big, many, now);
  assert.equal(big.activity.length, activity.MAX_ENTRIES);
  assert.equal(big.activity.at(-1)[0], `g${activity.MAX_ENTRIES + 49}`, 'the newest entries are kept');
});

test('query merges legacy playtime sessions, dedupes and filters by since', () => {
  const data = {
    activity: [['a', 100, 200], ['b', 300, 400]],
    playtime: { a: { seconds: 0, sessions: [[100, 200], [50, 80], 'bad'] }, junk: null },
  };
  const all = activity.query(data);
  assert.deepEqual(all.sessions, [['a', 50, 80], ['a', 100, 200], ['b', 300, 400]]);
  assert.equal(all.since, 50);
  const recent = activity.query(data, 150);
  assert.deepEqual(recent.sessions, [['a', 100, 200], ['b', 300, 400]]);
  assert.equal(recent.since, 50);
  assert.deepEqual(activity.query({}), { sessions: [], since: null });
});
