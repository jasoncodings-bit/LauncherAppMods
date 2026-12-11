// Launchpad icon set: 24x24 stroke icons (Lucide-like), drawn with currentColor.
//   icon(name, size = 16) -> <svg>   |   hydrateIcons(root) fills every [data-icon] placeholder.
(() => {
  const P = {
    play: '<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.4-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5Z" fill="currentColor"/>',
    star: '<path d="M12 2.8l2.84 5.76 6.36.92-4.6 4.49 1.08 6.33L12 17.31l-5.68 2.99 1.08-6.33-4.6-4.49 6.36-.92Z"/>',
    'star-filled': '<path d="M12 2.8l2.84 5.76 6.36.92-4.6 4.49 1.08 6.33L12 17.31l-5.68 2.99 1.08-6.33-4.6-4.49 6.36-.92Z" fill="currentColor"/>',
    folder: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.38a2 2 0 0 1 1.6.8l.9 1.2a2 2 0 0 0 1.6.8h6.52A2.5 2.5 0 0 1 22 10.3v7.2a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 3 17.5Z"/>',
    more: '<circle cx="5" cy="12" r="1.25" fill="currentColor"/><circle cx="12" cy="12" r="1.25" fill="currentColor"/><circle cx="19" cy="12" r="1.25" fill="currentColor"/>',
    puzzle: '<path d="M4 8.5A1.5 1.5 0 0 1 5.5 7H9a2.5 2.5 0 0 1 5 0h2.5A1.5 1.5 0 0 1 18 8.5V11a2.5 2.5 0 0 1 0 5v2.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5Z"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    refresh: '<path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.12L20.5 8.5"/><path d="M20.5 3.5v5h-5"/>',
    settings: '<path d="M20 7h-9M14 17H4"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>',
    'chevron-right': '<path d="m9 6 6 6-6 6"/>',
    'chevron-left': '<path d="m15 6-6 6 6 6"/>',
    'arrow-left': '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    tv: '<rect x="3" y="4.5" width="18" height="12.5" rx="2"/><path d="M8 20.5h8M12 17v3.5"/>',
    'external-link': '<path d="M14 4h6v6M10 14 20 4"/><path d="M18 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4.5"/>',
    trash: '<path d="M4 6.5h16M9.5 6.5V4.75A.75.75 0 0 1 10.25 4h3.5a.75.75 0 0 1 .75.75V6.5"/><path d="M6.5 6.5l.85 12.1A1.5 1.5 0 0 0 8.85 20h6.3a1.5 1.5 0 0 0 1.5-1.4l.85-12.1M10 10.5v6M14 10.5v6"/>',
    edit: '<path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z"/><path d="m14.5 5.5 3 3"/>',
    download: '<path d="M12 4v11M7 10.5l5 5 5-5"/><path d="M4.5 16.5v2A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5v-2"/>',
    alert: '<path d="M10.27 4.03 2.8 17a2 2 0 0 0 1.73 3h14.94a2 2 0 0 0 1.73-3L13.73 4.03a2 2 0 0 0-3.46 0Z"/><path d="M12 9.5v4M12 16.75v.01"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.75v.01"/>',
    gamepad: '<path d="M7.5 7h9a5 5 0 0 1 4.9 6.02l-.66 3.3a2.3 2.3 0 0 1-3.95 1.13L15 15.5H9l-1.8 1.95a2.3 2.3 0 0 1-3.95-1.13l-.66-3.3A5 5 0 0 1 7.5 7Z"/><path d="M8 9.5v3.5M6.25 11.25h3.5M15.5 11h.01M17.5 12.5h.01"/>',
    grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
    sort: '<path d="m3.5 8 3.5-3.5L10.5 8M7 4.5v15M20.5 16 17 19.5 13.5 16M17 19.5v-15"/>',
    image: '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><circle cx="9" cy="9" r="1.75"/><path d="m20.5 15-4.5-4.5L6 20.5"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    // cover size: one outlined frame split into a 3x3, 2x2 and 2x1 grid (same box, same stroke)
    'size-s': '<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M9.33 4v16M14.67 4v16M4 9.33h16M4 14.67h16"/>',
    'size-m': '<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M12 4v16M4 12h16"/>',
    'size-l': '<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M12 4v16"/>',
    hdd: '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M5 13 7.5 5.5A1.5 1.5 0 0 1 8.9 4.5h6.2a1.5 1.5 0 0 1 1.4 1L19 13M7 16.5h.01M10 16.5h.01"/>',
  };

  // aliases, so callers can use either name
  const ALIAS = { external: 'external-link', close: 'x', 'arrow-back': 'arrow-left', back: 'arrow-left', delete: 'trash', favorite: 'star', 'favorite-filled': 'star-filled', warning: 'alert', error: 'alert', controller: 'gamepad' };

  const NS = 'http://www.w3.org/2000/svg';
  function icon(name, size = 16) {
    if (!P[name] && ALIAS[name]) name = ALIAS[name];
    if (!P[name]) console.warn(`icon(): unknown icon "${name}"`);
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', size);
    svg.setAttribute('height', size);
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.75');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', `i i-${name}`);
    svg.innerHTML = P[name] || '';
    return svg;
  }

  // <span data-icon="folder" data-size="18"></span> -> svg (keeps the span as a wrapper)
  function hydrateIcons(root = document) {
    root.querySelectorAll('[data-icon]').forEach((n) => {
      n.replaceChildren(icon(n.dataset.icon, +n.dataset.size || 16));
      n.classList.add('ico');
    });
  }

  window.icon = icon;
  window.icon.names = Object.keys(P);
  window.icon.has = (name) => !!(P[name] || ALIAS[name]);
  window.hydrateIcons = hydrateIcons;
})();
