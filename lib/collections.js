// Collections: named groups of games the user puts together, stored as
//   data.collections = [{ id: 'col_<uuid>', name, games: [gameId, ...], created: ms }]
// The change functions take a loaded data object, update data.collections and return the IPC
// result; register() saves the data whenever that result is ok.
const { randomUUID } = require('crypto');
const { isId } = require('./ipc-guards');

const MAX_COLLECTIONS = 100;
const MAX_GAMES = 5000;
const MAX_NAME = 60;
const ID_RE = /^col_[A-Za-z0-9-]{1,64}$/;
const FULL = `A collection can hold up to ${MAX_GAMES.toLocaleString('en-US')} games.`;

const isCollectionId = (v) => typeof v === 'string' && ID_RE.test(v);
const fail = (error) => ({ ok: false, error });
// Names are one-line labels: control characters and runs of whitespace become a single space.
const cleanName = (v) => (typeof v === 'string' ? v.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim() : '');
const chars = (s) => [...s]; // by code point, so an emoji counts as one character
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

// The data file may be hand-edited or written by another version: keep every usable
// collection, drop the rest, and never throw.
function normalize(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const ids = new Set();
  for (const c of list) {
    if (out.length >= MAX_COLLECTIONS) break;
    if (!c || typeof c !== 'object' || !isCollectionId(c.id) || ids.has(c.id)) continue;
    const name = chars(cleanName(c.name)).slice(0, MAX_NAME).join('').trim();
    if (!name) continue;
    ids.add(c.id);
    const games = Array.isArray(c.games) ? [...new Set(c.games.filter((g) => isId(g)))].slice(0, MAX_GAMES) : [];
    out.push({ id: c.id, name, games, created: Number.isFinite(c.created) && c.created > 0 ? c.created : 0 });
  }
  return out;
}

function checkName(collections, raw, selfId = null) {
  const name = cleanName(raw);
  if (!name) return { error: 'Enter a name.' };
  if (chars(name).length > MAX_NAME) return { error: `Use ${MAX_NAME} characters or fewer.` };
  if (collections.some((c) => c.id !== selfId && sameName(c.name, name))) return { error: 'A collection with that name already exists.' };
  return { name };
}

function create(data, rawName) {
  const collections = normalize(data.collections);
  if (collections.length >= MAX_COLLECTIONS) return fail(`You can have up to ${MAX_COLLECTIONS} collections.`);
  const { name, error } = checkName(collections, rawName);
  if (error) return fail(error);
  const collection = { id: `col_${randomUUID()}`, name, games: [], created: Date.now() };
  collections.push(collection);
  data.collections = collections;
  return { ok: true, collection, collections };
}

function rename(data, id, rawName) {
  const collections = normalize(data.collections);
  const c = collections.find((x) => x.id === id);
  if (!c) return fail('Collection not found.');
  const { name, error } = checkName(collections, rawName, c.id);
  if (error) return fail(error);
  c.name = name;
  data.collections = collections;
  return { ok: true, collections };
}

function remove(data, id) {
  data.collections = normalize(data.collections).filter((c) => c.id !== id);
  return { ok: true, collections: data.collections };
}

function toggleGame(data, collectionId, gameId) {
  if (!isId(gameId)) return fail('Game not found.');
  const collections = normalize(data.collections);
  const c = collections.find((x) => x.id === collectionId);
  if (!c) return fail('Collection not found.');
  const added = !c.games.includes(gameId);
  if (added && c.games.length >= MAX_GAMES) return fail(FULL);
  c.games = added ? [...c.games, gameId] : c.games.filter((g) => g !== gameId);
  data.collections = collections;
  return { ok: true, collections, added };
}

// Puts the game in exactly the listed collections and takes it out of every other one.
// Ids that don't match a collection are ignored.
function setMembership(data, gameId, collectionIds) {
  if (!isId(gameId)) return fail('Game not found.');
  if (!Array.isArray(collectionIds)) return fail('Invalid collection list.');
  const want = new Set(collectionIds.filter(isCollectionId));
  const collections = normalize(data.collections);
  if (collections.some((c) => want.has(c.id) && !c.games.includes(gameId) && c.games.length >= MAX_GAMES)) return fail(FULL);
  for (const c of collections) {
    const has = c.games.includes(gameId);
    if (want.has(c.id) && !has) c.games.push(gameId);
    else if (!want.has(c.id) && has) c.games = c.games.filter((g) => g !== gameId);
  }
  data.collections = collections;
  return { ok: true, collections };
}

// Takes a deleted game out of every collection.
function removeGame(data, gameId) {
  const collections = normalize(data.collections);
  for (const c of collections) c.games = c.games.filter((g) => g !== gameId);
  data.collections = collections;
}

function register({ ipcMain, loadData, saveData }) {
  const change = (fn) => (_e, ...args) => {
    const data = loadData();
    const result = fn(data, ...args);
    if (result.ok) saveData(data);
    return result;
  };
  ipcMain.handle('collections:list', () => normalize(loadData().collections));
  ipcMain.handle('collections:create', change(create));
  ipcMain.handle('collections:rename', change(rename));
  ipcMain.handle('collections:remove', change(remove));
  ipcMain.handle('collections:toggleGame', change(toggleGame));
  ipcMain.handle('collections:setMembership', change(setMembership));
}

module.exports = {
  normalize, create, rename, remove, toggleGame, setMembership, removeGame, register,
  MAX_COLLECTIONS, MAX_GAMES, MAX_NAME,
};
