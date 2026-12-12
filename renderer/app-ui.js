// Library helpers used by renderer.js: cover size, the game menu (right-click and the hero's More
// button), loading skeletons and the toolbar dropdowns. Loaded before renderer.js; renderer globals
// are only touched at call time.

const GRID_SIZES = ['small', 'medium', 'large'];

function applyGridSize(size) {
  const v = GRID_SIZES.includes(size) ? size : 'medium';
  document.getElementById('grid').dataset.size = v;
  document.querySelectorAll('#gridSize [data-size]').forEach((b) => {
    const on = b.dataset.size === v;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on);
  });
  return v;
}

function skeletonCards(n = 14) {
  return Array.from({ length: n }, () => {
    const c = document.createElement('div');
    c.className = 'card skeleton';
    c.setAttribute('aria-hidden', 'true');
    c.innerHTML = '<div class="card-art shimmer"></div><div class="card-name shimmer"></div>';
    return c;
  });
}

function showLibrarySkeleton() {
  const grid = document.getElementById('grid');
  grid.replaceChildren(...skeletonCards());
  document.getElementById('empty').hidden = true;
  document.getElementById('hero').classList.add('loading');
  document.getElementById('count').textContent = '';
}
function hideLibrarySkeleton() {
  document.getElementById('hero').classList.remove('loading');
}

function modSkeletonCards(n = 6) {
  return Array.from({ length: n }, () => {
    const c = document.createElement('div');
    c.className = 'mod-card skeleton';
    c.setAttribute('aria-hidden', 'true');
    c.innerHTML = '<div class="mod-thumb shimmer"></div><div class="mod-body"><div class="sk-line shimmer w-40"></div><div class="sk-line lg shimmer w-65"></div><div class="sk-line shimmer"></div><div class="sk-line shimmer w-80"></div></div>';
    return c;
  });
}

// One menu for a game wherever it is opened, so the actions never drift apart.
function gameMenuItems(g) {
  const fav = state.favorites.has(g.id);
  const hidden = state.hidden.has(g.id);
  const running = state.running.has(g.id);
  const items = [
    { label: running ? 'Playing' : 'Play', icon: 'play', disabled: running, onSelect: () => launch(g.id) },
    { label: 'Game details', icon: 'info', onSelect: () => window.gamePage?.open(g.id) },
    'sep',
    { label: fav ? 'Remove from favorites' : 'Add to favorites', icon: fav ? 'star-filled' : 'star', onSelect: () => toggleFavorite(g.id) },
    window.Collections && { label: 'Add to collection…', icon: 'collection', onSelect: () => window.Collections.openPicker(g.id) },
    { label: hidden ? 'Show in library' : 'Hide from library', icon: hidden ? 'eye' : 'eye-off', onSelect: () => toggleHidden(g) },
    'sep',
    { label: 'Open install folder', icon: 'folder', disabled: g.source === 'custom' && g.missing, onSelect: () => lp.openFolder(g.id) },
    { label: 'Mods', icon: 'puzzle', onSelect: () => showModsFor(g.id) },
  ];
  if (g.source === 'steam') {
    items.push(
      { label: 'Open in Steam', icon: 'external-link', onSelect: () => lp.openSteam(g.id, 'library') },
      { label: 'Steam store page', icon: 'external-link', onSelect: () => lp.openSteam(g.id, 'store') },
    );
  }
  if (g.source === 'custom') {
    items.push('sep',
      { label: 'Edit…', icon: 'edit', onSelect: () => openModal(g) },
      { label: 'Remove from Launchpad', icon: 'trash', danger: true, onSelect: () => removeGame(g) });
  }
  return items;
}

function openCardMenu(g, e) {
  const node = e.currentTarget;
  node.classList.add('menu-open');
  UI.openMenu(gameMenuItems(g), { x: e.clientX, y: e.clientY }, { onClose: () => node.classList.remove('menu-open') });
}

(() => {
  hydrateIcons();
  UI.dropdown(document.getElementById('sort'));
  UI.dropdown(document.getElementById('sourceFilter'));
  UI.dropdown(document.getElementById('modGame'));

  document.getElementById('closeModal').addEventListener('click', () => closeModal());
  const cover = document.getElementById('coverPreview');
  cover.dataset.tip = 'Choose cover art';
  cover.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cover.click(); }
  });

  document.querySelectorAll('#gridSize [data-size]').forEach((b) =>
    b.addEventListener('click', () => {
      const v = applyGridSize(b.dataset.size);
      window.api.setSetting('gridSize', v);
    })
  );
})();
