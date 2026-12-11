// Auto-update from GitHub Releases.
//
// Releases tagged `launchpad-v<x.y.z>` on UPDATE_REPO with a `Launchpad-<x.y.z>-win64.zip` asset are updates.
// The repo is fixed here on purpose: the mod source in Settings can be changed by the user, but the code
// Launchpad runs only ever comes from this repo's releases.
//
// Flow: check() → the renderer shows "Update to vX" → download() fetches and unpacks the zip into a temp
// folder (same zip-slip and link checks as BepInEx) → the NEW Launchpad.exe is started with
// `--apply-update <targetDir> <oldPid>` and this one quits → the new exe waits for the old one to exit,
// copies itself over targetDir, refreshes shortcuts and relaunches. A failed update leaves the old copy as it was.
const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { checkArchiveEntries, run, listTree } = require('./mods');

const UPDATE_REPO = 'jasoncodings-bit/LauncherAppMods';
const TAG_RE = /^launchpad-v(\d+)\.(\d+)\.(\d+)$/;
const ASSET_RE = /^Launchpad-[\d.]+-win64\.zip$/i;
const ASSET_URL = `https://github.com/${UPDATE_REPO}/releases/download/`;
const CHECK_EVERY = 6 * 60 * 60 * 1000;

const tarPath = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const parse = (v) => String(v).split('.').map((n) => parseInt(n, 10) || 0);
function newer(a, b) {
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

let ctx = null;
let latest = null; // { version, url, size, notes, page }
let busy = false;

const send = (ch, ...a) => { const w = ctx.getWin(); if (w && !w.isDestroyed()) w.webContents.send(ch, ...a); };

async function check() {
  const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases?per_page=20`, { headers: await ctx.headers() });
  if (!res.ok) throw new Error(res.status === 403 || res.status === 429 ? 'GitHub is rate-limiting requests. Try again later.' : `GitHub error ${res.status}`);
  let best = null;
  for (const r of await res.json()) {
    const m = !r.draft && !r.prerelease && TAG_RE.exec(r.tag_name || '');
    if (!m) continue;
    const version = `${m[1]}.${m[2]}.${m[3]}`;
    const asset = (r.assets || []).find((a) => ASSET_RE.test(a.name) && String(a.browser_download_url).startsWith(ASSET_URL));
    if (asset && (!best || newer(version, best.version))) best = { version, url: asset.browser_download_url, size: asset.size, notes: r.body || '', page: r.html_url };
  }
  latest = best && newer(best.version, app.getVersion()) ? best : null;
  return { ok: true, current: app.getVersion(), update: latest, checkedAt: Date.now() };
}

async function checkQuietly() {
  try {
    const r = await check();
    if (r.update) send('update:available', r.update);
  } catch (e) { ctx.log?.warn?.('update check failed', e.message); }
}

async function download() {
  if (!latest) return { ok: false, error: 'No update available.' };
  if (busy) return { ok: false, error: 'Already updating.' };
  busy = true;
  const tmp = app.getPath('temp');
  const zip = path.join(tmp, `launchpad-update-${latest.version}-${process.pid}.zip`);
  let stage = null;
  try {
    const r = await fetch(latest.url, { headers: { 'User-Agent': 'Launchpad-Launcher' } });
    if (!r.ok) throw new Error(`Download failed (HTTP ${r.status})`);
    const total = Number(r.headers.get('content-length')) || latest.size || 0;
    const out = fs.createWriteStream(zip);
    let received = 0;
    let lastSent = 0;
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length;
      if (!out.write(Buffer.from(value))) await new Promise((res) => out.once('drain', res));
      if (Date.now() - lastSent > 150) { lastSent = Date.now(); send('update:progress', { phase: 'Downloading', received, total }); }
    }
    await new Promise((res) => out.end(res));
    send('update:progress', { phase: 'Unpacking' });

    checkArchiveEntries((await run(tarPath(), ['-tf', zip])).split('\n'));
    stage = fs.mkdtempSync(path.join(tmp, 'launchpad-update-'));
    await run(tarPath(), ['-xf', zip, '-C', stage]);
    listTree(stage); // no links or odd entries
    // the zip holds one folder (Launchpad-x.y.z) with Launchpad.exe inside
    let appDir = stage;
    if (!fs.existsSync(path.join(appDir, 'Launchpad.exe'))) {
      const sub = fs.readdirSync(stage, { withFileTypes: true }).filter((e) => e.isDirectory());
      if (sub.length === 1) appDir = path.join(stage, sub[0].name);
    }
    const exe = path.join(appDir, 'Launchpad.exe');
    if (!fs.existsSync(exe) || !fs.existsSync(path.join(appDir, 'resources', 'app', 'main.js'))) throw new Error('The update download looks incomplete.');

    send('update:progress', { phase: 'Restarting' });
    const target = path.dirname(process.execPath);
    spawn(exe, ['--apply-update', target, String(process.pid)], { cwd: appDir, detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => app.quit(), 300);
    return { ok: true };
  } catch (e) {
    busy = false;
    if (stage) fs.rmSync(stage, { recursive: true, force: true });
    return { ok: false, error: String(e.message || e).replace('BepInEx archive', 'The update') };
  } finally {
    fs.rmSync(zip, { force: true });
  }
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs in the NEW exe (from the temp folder): wait for the old one, copy over it, relaunch. */
async function apply(target, oldPid, installer) {
  const from = path.dirname(process.execPath);
  for (let i = 0; i < 60 && oldPid && alive(oldPid); i++) await sleep(250);
  await sleep(800); // let its helper processes release their files
  let err = null;
  for (let i = 0; i < 20; i++) {
    try { installer.copyApp(from, target); err = null; break; } catch (e) { err = e; await sleep(500); }
  }
  if (!err && installer.isInstallDir(target)) {
    try { await installer.refreshInstall(target); } catch {}
  }
  // Relaunch whichever copy we have: the updated one, or the old one if copying failed.
  spawn(path.join(target, path.basename(process.execPath)), err ? [] : ['--updated'], { cwd: target, detached: true, stdio: 'ignore' }).unref();
  // Our own temp folder is removed by the relaunched app (cleanup()).
}

/** Remove old temp update folders (the relaunched app runs this). */
function cleanup() {
  try {
    const tmp = app.getPath('temp');
    for (const name of fs.readdirSync(tmp)) {
      if (!/^launchpad-update-/.test(name)) continue;
      const p = path.join(tmp, name);
      try { if (Date.now() - fs.statSync(p).mtimeMs > 60_000) fs.rmSync(p, { recursive: true, force: true }); } catch {}
    }
  } catch {}
}

function init(c) {
  ctx = c;
  ipcMain.handle('update:check', async () => { try { return await check(); } catch (e) { return { ok: false, error: e.message, current: app.getVersion() }; } });
  ipcMain.handle('update:download', () => download());
  ipcMain.handle('update:state', () => ({ current: app.getVersion(), update: latest, packaged: app.isPackaged }));
  if (!app.isPackaged) return; // no self-update when running from source
  setTimeout(cleanup, 20_000);
  setTimeout(checkQuietly, 8_000);
  setInterval(checkQuietly, CHECK_EVERY).unref?.();
}

module.exports = { init, apply, newer, UPDATE_REPO };
