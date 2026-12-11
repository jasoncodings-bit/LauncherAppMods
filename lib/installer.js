// One-click setup for the packaged app (no admin, no Node/npm, nothing to download).
//
// When Launchpad.exe runs from anywhere other than its install folder (e.g. a zip just
// extracted into Downloads), it offers to install itself:
//   - copies its own folder to %LOCALAPPDATA%\Programs\Launchpad
//   - adds Start menu and desktop shortcuts
//   - registers an uninstall entry under HKCU (Settings → Apps → Launchpad)
//   - relaunches from the installed copy.
// `Launchpad.exe --uninstall` (what Windows runs from Settings → Apps) removes all of that.
// Settings, favorites and play history in %APPDATA%\launchpad are kept unless the user ticks the box.
//
// No separate setup.exe or script on purpose: an unsigned installer would be blocked by
// Smart App Control, while Launchpad.exe is the unmodified, reputable electron.exe.
const { app, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');

const APP_NAME = 'Launchpad';
const UNINSTALL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Launchpad';
const APP_ID = 'com.launchpad.app';

// Test overrides (used only by the test harness; never set in normal use).
const installDir = () => process.env.LAUNCHPAD_INSTALL_DIR || path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'Programs', APP_NAME);
const shortcutDirs = () => process.env.LAUNCHPAD_SHORTCUT_DIR
  ? [process.env.LAUNCHPAD_SHORTCUT_DIR]
  : [app.getPath('desktop'), path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')];
const registerUninstall = () => !process.env.LAUNCHPAD_SHORTCUT_DIR;

const here = () => path.dirname(process.execPath);
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const exeName = () => path.basename(process.execPath);

function reg(args) {
  return new Promise((resolve) => execFile('reg', args, { windowsHide: true }, (err) => resolve(!err)));
}

function writeShortcuts(dir) {
  const exe = path.join(dir, exeName());
  const icon = path.join(dir, 'resources', 'app', 'build', 'icon.ico');
  for (const d of shortcutDirs()) {
    try {
      fs.mkdirSync(d, { recursive: true });
      shell.writeShortcutLink(path.join(d, `${APP_NAME}.lnk`), 'create', {
        target: exe, cwd: dir, icon: fs.existsSync(icon) ? icon : exe, iconIndex: 0, appUserModelId: APP_ID, description: 'Launch your games',
      });
    } catch {}
  }
}

function removeShortcuts() {
  for (const d of shortcutDirs()) {
    const lnk = path.join(d, `${APP_NAME}.lnk`);
    try {
      // Only remove shortcuts that point at the installed copy, never ones the user made elsewhere.
      const target = shell.readShortcutLink(lnk).target || '';
      if (same(path.dirname(target), installDir())) fs.rmSync(lnk, { force: true });
    } catch {}
  }
}

async function writeUninstallEntry(dir) {
  if (!registerUninstall()) return;
  const exe = path.join(dir, exeName());
  const icon = path.join(dir, 'resources', 'app', 'build', 'icon.ico');
  const values = [
    ['DisplayName', 'REG_SZ', APP_NAME],
    ['DisplayVersion', 'REG_SZ', app.getVersion()],
    ['Publisher', 'REG_SZ', APP_NAME],
    ['DisplayIcon', 'REG_SZ', fs.existsSync(icon) ? icon : exe],
    ['InstallLocation', 'REG_SZ', dir],
    ['UninstallString', 'REG_SZ', `"${exe}" --uninstall`],
    ['NoModify', 'REG_DWORD', '1'],
    ['NoRepair', 'REG_DWORD', '1'],
  ];
  for (const [name, type, data] of values) await reg(['add', UNINSTALL_KEY, '/v', name, '/t', type, '/d', data, '/f']);
}

/** True when this is a packaged copy running outside the install folder and the user hasn't opted out. */
function shouldOffer(loadData) {
  if (!app.isPackaged || process.platform !== 'win32') return false;
  if (['--uninstall', '--no-install', '--updated'].some((a) => process.argv.includes(a))) return false; // never right after an auto-update
  if (same(here(), installDir())) return false;
  try { if (loadData().settings.skipInstallPrompt) return false; } catch {}
  return true;
}

function copyApp(from, to) {
  // Replace an older install. Copy to a temp folder first so a failed copy never leaves a half install.
  const tmp = `${to}.new`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, tmp, { recursive: true });
  if (fs.existsSync(to)) {
    const old = `${to}.old`;
    fs.rmSync(old, { recursive: true, force: true });
    fs.renameSync(to, old); // fails if the installed copy is running, which is caught below
    fs.renameSync(tmp, to);
    fs.rmSync(old, { recursive: true, force: true });
  } else {
    fs.renameSync(tmp, to);
  }
}

/**
 * Ask, and install if the user agrees. Resolves true if Launchpad was installed and the
 * installed copy started (the caller should quit), false to carry on running from here.
 */
async function offer({ loadData, saveData }) {
  const dir = installDir();
  const updating = fs.existsSync(path.join(dir, exeName()));
  const r = await dialog.showMessageBox({
    type: 'question',
    title: APP_NAME,
    message: updating ? 'Update the installed Launchpad?' : 'Install Launchpad on this PC?',
    detail: updating
      ? `This replaces the copy in ${dir}. Your settings, favorites and play history are kept.`
      : `Launchpad will be copied to ${dir} and get Start menu and desktop shortcuts. No admin rights needed. You can uninstall it any time from Settings → Apps.`,
    buttons: [updating ? 'Update' : 'Install', 'Run without installing'],
    defaultId: 0,
    cancelId: 1,
    checkboxLabel: 'Don’t ask again',
    noLink: true,
  });
  if (r.checkboxChecked && r.response === 1) {
    try { const d = loadData(); d.settings.skipInstallPrompt = true; saveData(d); } catch {}
  }
  if (r.response !== 0) return false;

  try {
    copyApp(here(), dir);
    writeShortcuts(dir);
    await writeUninstallEntry(dir);
  } catch (e) {
    const busy = /EBUSY|EPERM|EACCES/.test(e.code || '');
    await dialog.showMessageBox({
      type: 'error',
      title: APP_NAME,
      message: 'Launchpad couldn’t be installed.',
      detail: busy ? 'The installed copy is open. Close it (including from the system tray) and try again.' : String(e.message || e),
    });
    return false;
  }
  spawn(path.join(dir, exeName()), [], { cwd: dir, detached: true, stdio: 'ignore' }).unref();
  return true;
}

/** `--uninstall`: remove shortcuts, the uninstall entry and (after exit) the install folder. */
async function uninstall({ dataDir }) {
  const dir = installDir();
  const r = await dialog.showMessageBox({
    type: 'warning',
    title: APP_NAME,
    message: 'Uninstall Launchpad?',
    detail: 'Your games and installed mods are not touched.',
    buttons: ['Uninstall', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    checkboxLabel: 'Also delete my Launchpad settings, favorites and play history',
    noLink: true,
  });
  if (r.response !== 0) return;
  removeShortcuts();
  if (registerUninstall()) await reg(['delete', UNINSTALL_KEY, '/f']);
  const targets = [];
  if (same(here(), dir) || fs.existsSync(path.join(dir, exeName()))) targets.push(dir);
  if (r.checkboxChecked && dataDir) targets.push(dataDir);
  if (targets.length) {
    // This exe can't delete its own folder while running: let a detached cmd do it once we've exited.
    const cmds = targets.map((t) => `rmdir /s /q "${t}"`).join(' & ');
    // windowsVerbatimArguments: Node would otherwise escape the quotes in a way cmd.exe doesn't understand.
    spawn('cmd.exe', ['/d', '/s', '/c', `"ping 127.0.0.1 -n 4 >nul & ${cmds}"`], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref();
  }
}

module.exports = {
  APP_ID, shouldOffer, offer, uninstall, installDir, copyApp,
  isInstallDir: (dir) => same(dir, installDir()),
  // after an auto-update: shortcuts and the Settings → Apps entry (version number) stay current
  refreshInstall: async (dir) => { writeShortcuts(dir); await writeUninstallEntry(dir); },
};
