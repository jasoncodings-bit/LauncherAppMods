// Renders the app icon with Electron and writes build/icon.ico (PNG-in-ICO, 256 + 48 + 32 + 16 px).
// Run: npx electron build/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

// Dark tile (the app's surface colour) with a white rocket, accent fins, window and flame (accent: Ignition orange).
const SVG = `<svg width="256" height="256" viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg">
  <rect width="256" height="256" rx="58" fill="#111215"/>
  <rect x="1.5" y="1.5" width="253" height="253" rx="56.5" fill="none" stroke="#2a2b31" stroke-width="3"/>
  <path d="M90 134 L62 166 Q57 173 66 173 L92 173 Z M166 134 L194 166 Q199 173 190 173 L164 173 Z" fill="#ff7a2f"/>
  <path d="M128 46 C156 70 169 102 169 138 L169 172 L87 172 L87 138 C87 102 100 70 128 46 Z" fill="#f1f3f7"/>
  <circle cx="128" cy="114" r="15" fill="#ff7a2f"/>
  <path d="M112 184 L144 184 C144 200 136 210 128 218 C120 210 112 200 112 184 Z" fill="#ff7a2f"/>
</svg>`;
const html = `<html><body style="margin:0;background:transparent">${SVG}</body></html>`;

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
