// Renders the app icon with Electron and writes build/icon.ico (PNG-in-ICO, 256 + 48 + 32 + 16 px).
// Run: npx electron build/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const html = `<html><body style="margin:0;background:transparent">
<div style="width:256px;height:256px;border-radius:56px;background:linear-gradient(135deg,#6c8cff,#9b7bff);display:flex;align-items:center;justify-content:center">
  <svg width="140" height="140" viewBox="0 0 24 24"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" fill="#fff"/></svg>
</div></body></html>`;

function ico(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
  let offset = 6 + 16 * pngs.length;
  const entries = pngs.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0); e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8); e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 256, height: 256, show: false, frame: false, transparent: true, useContentSize: true });
  await win.loadURL('data:text/html,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 300));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 256, height: 256 });
  const base = img.resize({ width: 256, height: 256, quality: 'best' });
  const pngs = [256, 48, 32, 16].map((s) => ({ size: s, data: (s === 256 ? base : base.resize({ width: s, height: s, quality: 'best' })).toPNG() }));
  fs.writeFileSync(path.join(__dirname, 'icon.ico'), ico(pngs));
  fs.writeFileSync(path.join(__dirname, 'icon.png'), base.toPNG());
  app.quit();
});
