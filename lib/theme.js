// The Windows accent color, for the renderer's "system" accent option.
// Electron reports it as RRGGBBAA; the renderer gets '#rrggbb', or null when there is none.
const ACCENT_RE = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i;

function accentHex(raw) {
  const m = typeof raw === 'string' ? ACCENT_RE.exec(raw.trim()) : null;
  return m ? `#${m[1].toLowerCase()}` : null;
}

function readAccent(systemPreferences) {
  try {
    return typeof systemPreferences.getAccentColor === 'function' ? accentHex(systemPreferences.getAccentColor()) : null;
  } catch {
    return null;
  }
}

// send(channel, ...args) delivers to the main window.
function register({ ipcMain, systemPreferences, send }) {
  ipcMain.handle('theme:get', () => ({ systemAccent: readAccent(systemPreferences) }));
  if (typeof systemPreferences.on !== 'function') return;
  systemPreferences.on('accent-color-changed', (_e, color) => {
    send('theme:accentChanged', accentHex(color) || readAccent(systemPreferences));
  });
}

module.exports = { accentHex, readAccent, register };
