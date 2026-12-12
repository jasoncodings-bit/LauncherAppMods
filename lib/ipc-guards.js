// Validation for values that arrive from the renderer over IPC. The renderer is our own
// code, but it renders text from mod repos, READMEs and Steam news, so main treats every
// argument as untrusted: ids must be short strings, URLs must be https, paths absolute.
const path = require('path');

const isId = (v, max = 512) => typeof v === 'string' && v.length > 0 && v.length <= max;

// Only https:// links go to the default browser (no file:, javascript:, custom schemes,
// no credentials in the URL). Returns the normalized href, or null.
function safeExternalUrl(url) {
  if (typeof url !== 'string' || url.length > 4096) return null;
  let u;
  try { u = new URL(url.trim()); } catch { return null; }
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null;
  return u.href;
}

// setSetting is for plain UI preferences. Settings with their own validated IPC
// (Steam folder, mod repo, close action, hotkey) can't be written through it.
const PROTECTED_SETTINGS = new Set(['steamPath', 'modRepo', 'closeAction', 'globalHotkey']);
// Preferences that only take one of a few values. Writing undefined clears one back to its default.
const SETTING_CHOICES = {
  accent: ['ignition', 'cobalt', 'violet', 'emerald', 'rose', 'system'],
  libraryView: ['grid', 'list'],
};
// Preferences with their own format. '' resets one to automatic.
const SETTING_FORMATS = {
  priceCurrency: (v) => v === '' || (typeof v === 'string' && /^[A-Z]{3}$/.test(v)),
};
function checkSetting(key, value) {
  if (typeof key !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key)) return 'Invalid setting name.';
  if (PROTECTED_SETTINGS.has(key)) return 'That setting can’t be changed here.';
  if (value === undefined) return null;
  if (Object.hasOwn(SETTING_CHOICES, key) && !SETTING_CHOICES[key].includes(value)) return 'Invalid setting value.';
  if (Object.hasOwn(SETTING_FORMATS, key) && !SETTING_FORMATS[key](value)) return 'Invalid setting value.';
  let text;
  try { text = JSON.stringify(value); } catch { return 'Invalid setting value.'; }
  if (text === undefined || text.length > 10000) return 'Invalid setting value.';
  if (typeof value === 'number' && !Number.isFinite(value)) return 'Invalid setting value.';
  return null;
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

// A custom game from the Add/Edit dialog. Throws on anything unusable.
function sanitizeCustom(g) {
  if (!g || typeof g !== 'object') throw new Error('Invalid game.');
  const p = str(g.path, 1024).trim();
  if (!p || !path.isAbsolute(p) || /[\0\r\n"<>|*?]/.test(p) || /^\\\\[?.]\\/.test(p)) throw new Error('Pick the game’s file again.');
  const cover = str(g.cover, 1024).trim();
  if (cover && (!path.isAbsolute(cover) || /[\0\r\n"<>|*?]/.test(cover))) throw new Error('Pick the cover image again.');
  // an id is only kept to edit an existing custom game (main.js checks it is one)
  const id = g.id;
  if (id != null && id !== '' && !isId(id, 200)) throw new Error('Invalid game.');
  return {
    id: id || null,
    name: str(g.name, 200).trim() || path.basename(p, path.extname(p)) || 'Untitled',
    path: path.normalize(p),
    args: str(g.args, 2000).replace(/[\0\r\n]/g, ' '),
    cover: cover ? path.normalize(cover) : '',
  };
}

module.exports = { isId, safeExternalUrl, checkSetting, sanitizeCustom, PROTECTED_SETTINGS };
