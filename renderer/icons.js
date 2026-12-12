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
    home: '<path d="M4 10.4 12 4l8 6.4V19a1.5 1.5 0 0 1-1.5 1.5H15v-5.5H9v5.5H5.5A1.5 1.5 0 0 1 4 19Z"/>',
    chart: '<path d="M4 20h16"/><rect x="5.5" y="11" width="3" height="6" rx="1"/><rect x="10.5" y="5.5" width="3" height="11.5" rx="1"/><rect x="15.5" y="13.5" width="3" height="3.5" rx="1"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>',
    'eye-off': '<path d="M3.5 3.5l17 17"/><path d="M10.6 5.6A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17.6 17.6 0 0 1-3.2 3.9M6.4 6.8C3.9 8.6 2.5 12 2.5 12S6 18.5 12 18.5a9.2 9.2 0 0 0 4.3-1.1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    filter: '<path d="M4 5.5h16l-6.2 7.2v5.5l-3.6 1.8v-7.3Z"/>',
    list: '<path d="M9 6.5h11M9 12h11M9 17.5h11"/><path d="M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01"/>',
    collection: '<rect x="3.5" y="8.5" width="17" height="11.5" rx="2"/><path d="M6 5.5h12M8.5 2.75h7"/>',
    keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M8 14h8"/>',
    command: '<path d="M9 9V6.5A2.5 2.5 0 1 0 6.5 9H9Zm0 0h6m-6 0v6m6-6V6.5A2.5 2.5 0 1 1 17.5 9H15Zm0 0v6m0 0H9m6 0v2.5a2.5 2.5 0 1 0 2.5-2.5H15Zm-6 0v2.5A2.5 2.5 0 1 1 6.5 15H9Z"/>',
    shuffle: '<path d="M16 3.5h4.5V8M3.5 20 20.5 3.5M20.5 16v4.5H16M14.5 14.5l6 6M3.5 4l5.5 5.5"/>',
    calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
    trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0Z"/><path d="M8 6H5.5a2 2 0 0 0 0 4H8M16 6h2.5a2 2 0 0 1 0 4H16M12 13v3.5M8.5 20h7M10 20l.5-3.5h3l.5 3.5"/>',
    timer: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 1.5M9.5 2.5h5"/>',
    flame: '<path d="M12 21c-3.9 0-6.5-2.6-6.5-6.2 0-3.5 2.6-5.4 3.8-8.3.4 1.9 1.4 3 2.7 3.6C12 7 13.5 4.6 15.4 3c-.2 3.2 3.1 5.5 3.1 10.4C18.5 18.3 15.9 21 12 21Z"/>',
    'arrow-right': '<path d="M5 12h14M13 6l6 6-6 6"/>',
    sparkle: '<path d="M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8Z"/><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7Z"/>',
    palette: '<path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.9-.5-1.2a1.7 1.7 0 0 1 1.3-2.9h2a3.9 3.9 0 0 0 3.9-3.9c0-4.1-3.8-7.3-8.5-7.3Z"/><circle cx="7.8" cy="11.5" r="1" fill="currentColor"/><circle cx="10.5" cy="7.8" r="1" fill="currentColor"/><circle cx="15" cy="8" r="1" fill="currentColor"/>',
    rocket: '<path d="M12 2.5c2.9 2.4 4.3 5.7 4.3 9.4v4.6H7.7v-4.6c0-3.7 1.4-7 4.3-9.4Z"/><circle cx="12" cy="9.5" r="1.6"/><path d="M7.7 12.5 5 15.6c-.4.5-.1 1 .5 1h2.2M16.3 12.5 19 15.6c.4.5.1 1-.5 1h-2.2M10.3 19.5h3.4"/>',
    'circle-check': '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.4 2.4 4.6-4.9"/>',
    'folder-plus': '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.38a2 2 0 0 1 1.6.8l.9 1.2a2 2 0 0 0 1.6.8h6.52A2.5 2.5 0 0 1 22 10.3v7.2a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 3 17.5Z"/><path d="M12.5 11v6M9.5 14h6"/>',
    minus: '<path d="M5 12h14"/>',
  };

  const NS = 'http://www.w3.org/2000/svg';
  function icon(name, size = 16) {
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
  window.icon.has = (name) => !!P[name];
  window.hydrateIcons = hydrateIcons;
})();
