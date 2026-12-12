// Accent color. Loaded in <head> so the saved accent is applied before the first paint.
//   Theme.ACCENTS                 preset id -> { name, hex }
//   Theme.apply(id, systemHex?)   sets the --accent* custom properties ('system' uses the Windows accent)
//   Theme.current                 the applied preset id
// The chosen id is saved in settings (accent) by Settings; localStorage only mirrors it for first paint.
(() => {
  const ACCENTS = {
    ignition: { name: 'Ignition', hex: '#ff7a2f' },
    cobalt: { name: 'Cobalt', hex: '#4f8cff' },
    violet: { name: 'Violet', hex: '#9473ff' },
    emerald: { name: 'Emerald', hex: '#22c58b' },
    rose: { name: 'Rose', hex: '#ff5c7a' },
    system: { name: 'Windows', hex: null },
  };
  const DEFAULT = 'ignition';
  const KEY = 'lp.accent';

  const toRgb = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const toHex = (rgb) => '#' + rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  const luminance = (rgb) => {
    const [r, g, b] = rgb.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

  const WHITE = [255, 255, 255];
  const INK = [16, 10, 6];
  const SURFACE = [17, 18, 21];

  function tokens(hex) {
    let rgb = toRgb(hex) || toRgb(ACCENTS[DEFAULT].hex);
    // very dark system accents disappear on the dark surfaces: lift them until they read
    for (let i = 0; i < 8 && contrast(rgb, SURFACE) < 3.2; i++) rgb = mix(rgb, WHITE, 0.18);
    const onAccent = contrast(rgb, INK) >= contrast(rgb, WHITE) ? INK : WHITE;
    let text = rgb;
    for (let i = 0; i < 8 && contrast(text, SURFACE) < 5.2; i++) text = mix(text, WHITE, 0.14);
    return {
      '--accent': toHex(rgb),
      '--accent-hover': toHex(mix(rgb, WHITE, 0.12)),
      '--accent-press': toHex(mix(rgb, [0, 0, 0], 0.1)),
      '--accent-soft': `rgba(${rgb.map(Math.round).join(', ')}, 0.16)`,
      '--accent-softer': `rgba(${rgb.map(Math.round).join(', ')}, 0.09)`,
      '--accent-ring': `rgba(${rgb.map(Math.round).join(', ')}, 0.38)`,
      '--accent-text': toHex(text),
      '--on-accent': toHex(onAccent),
    };
  }

  let systemHex = null;
  const Theme = {
    ACCENTS,
    DEFAULT,
    current: DEFAULT,
    apply(id, sysHex) {
      if (sysHex !== undefined) systemHex = sysHex;
      const key = ACCENTS[id] ? id : DEFAULT;
      const hex = key === 'system' ? systemHex || ACCENTS[DEFAULT].hex : ACCENTS[key].hex;
      const root = document.documentElement.style;
      for (const [k, v] of Object.entries(tokens(hex))) root.setProperty(k, v);
      Theme.current = key;
      try { localStorage.setItem(KEY, JSON.stringify({ id: key, hex })); } catch {}
      return key;
    },
    hexOf(id) { return id === 'system' ? systemHex : ACCENTS[id]?.hex || null; },
  };
  window.Theme = Theme;

  // first paint: the last applied accent (the system color is remembered too, until main reports it)
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (saved && ACCENTS[saved.id]) Theme.apply(saved.id, saved.id === 'system' ? saved.hex : undefined);
    else Theme.apply(DEFAULT);
  } catch { Theme.apply(DEFAULT); }
})();
