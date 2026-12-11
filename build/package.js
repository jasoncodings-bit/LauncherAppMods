// Builds release/Launchpad/Launchpad.exe.
//
// Why not electron-packager? It edits the exe (icon + version info), which turns it into a
// brand-new unknown file that Windows Smart App Control blocks. Here the official
// electron.exe is copied byte-for-byte and only renamed, so it keeps Electron's reputation.
// The app's own icon is still used for the window, taskbar and desktop shortcut.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const electronDist = path.join(root, 'node_modules', 'electron', 'dist');
const out = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'release', 'Launchpad');
const APP_FILES = ['package.json', 'main.js', 'preload.js', 'renderer', 'lib', path.join('build', 'icon.ico')];

if (!fs.existsSync(path.join(electronDist, 'electron.exe'))) {
  console.error('Electron is missing. Run: node node_modules/electron/install.js');
  process.exit(1);
}

try {
  fs.rmSync(out, { recursive: true, force: true });
} catch (e) {
  console.error('Couldn’t replace the old build. Close Launchpad and try again.');
  process.exit(1);
}

fs.cpSync(electronDist, out, { recursive: true });
fs.renameSync(path.join(out, 'electron.exe'), path.join(out, 'Launchpad.exe'));
fs.rmSync(path.join(out, 'resources', 'default_app.asar'), { force: true });

const appDir = path.join(out, 'resources', 'app');
for (const f of APP_FILES) fs.cpSync(path.join(root, f), path.join(appDir, f), { recursive: true });

console.log('Built', path.join(out, 'Launchpad.exe'));
