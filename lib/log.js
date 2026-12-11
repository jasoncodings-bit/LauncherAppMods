// Small file logger: userData/logs/launchpad.log, rotated at 1 MB (keeps launchpad.1.log … launchpad.3.log).
// Lines are buffered and appended on the next tick; flushSync() runs on exit so nothing is lost on a crash.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 1024 * 1024;
const KEEP = 3;
let dir = null;
let file = null;
let size = 0;
let buf = [];
let scheduled = false;

function init() {
  if (file) return true;
  try {
    dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, 'launchpad.log');
    try { size = fs.statSync(file).size; } catch { size = 0; }
    return true;
  } catch {
    return false;
  }
}

function rotate() {
  try {
    for (let i = KEEP - 1; i >= 1; i--) {
      const from = path.join(dir, `launchpad.${i}.log`);
      if (fs.existsSync(from)) fs.renameSync(from, path.join(dir, `launchpad.${i + 1}.log`));
    }
    fs.renameSync(file, path.join(dir, 'launchpad.1.log'));
  } catch {}
  size = 0;
}

function flushSync() {
  if (!buf.length || !init()) return;
  const text = buf.join('');
  buf = [];
  try {
    if (size + text.length > MAX_BYTES) rotate();
    fs.appendFileSync(file, text);
    size += Buffer.byteLength(text);
  } catch {}
}

function fmt(v) {
  if (v instanceof Error) return v.stack || `${v.name}: ${v.message}`;
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

function write(level, args) {
  const text = args.map(fmt).join(' ').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '?');
  const line = `${new Date().toISOString()} ${level.padEnd(5)} ${text}\n`;
  buf.push(line);
  if (level === 'ERROR' || level === 'WARN') process.stderr.write(line);
  if (!scheduled) {
    scheduled = true;
    setImmediate(() => { scheduled = false; flushSync(); });
  }
}

const log = {
  info: (...a) => write('INFO', a),
  warn: (...a) => write('WARN', a),
  error: (...a) => write('ERROR', a),
  flushSync,
  get file() { init(); return file; },
};

// Timing helper: const done = log.time('scan'); …; done() -> logs "scan 42ms"
log.time = (label) => {
  const s = performance.now();
  return (extra = '') => {
    const ms = Math.round(performance.now() - s);
    log.info(`${label} ${ms}ms${extra ? ' ' + extra : ''}`);
    return ms;
  };
};

let installed = false;
log.installCrashHandlers = () => {
  if (installed) return;
  installed = true;
  process.on('uncaughtException', (e) => { log.error('uncaughtException', e); flushSync(); });
  process.on('unhandledRejection', (e) => log.error('unhandledRejection', e));
  process.on('exit', flushSync);
  app.on('will-quit', flushSync);
  app.on('child-process-gone', (_e, d) => log.warn('child-process-gone', d));

  // A crashed or killed renderer leaves a blank window: log it and reload, at most 3 times a minute.
  const reloads = [];
  app.on('render-process-gone', (_e, wc, details) => {
    log.error('render-process-gone', details);
    if (details.reason === 'clean-exit' || wc.isDestroyed()) return;
    const now = Date.now();
    while (reloads.length && now - reloads[0] > 60000) reloads.shift();
    if (reloads.length >= 3) return log.error('renderer keeps crashing; not reloading again');
    reloads.push(now);
    setTimeout(() => { if (!wc.isDestroyed()) wc.reload(); }, 250);
  });
  app.on('web-contents-created', (_e, wc) => {
    wc.on('unresponsive', () => log.warn('renderer unresponsive', wc.getURL()));
    wc.on('preload-error', (_e2, p, err) => log.error('preload-error', p, err));
  });

  const { ipcMain } = require('electron');
  // renderer errors forwarded by renderer/perf.js
  ipcMain.on('logError', (_e, info) => {
    const i = info && typeof info === 'object' ? info : { msg: info };
    log.error(`renderer ${String(i.kind || 'error')}:`, String(i.msg || '').slice(0, 2000), String(i.stack || '').slice(0, 4000));
  });
};

// Runs fn and never throws: a failing scanner logs and returns the fallback instead of breaking the library.
log.safe = async (label, fn, fallback) => {
  try {
    return await fn();
  } catch (e) {
    log.error(`${label} failed:`, e);
    return fallback;
  }
};

module.exports = log;
