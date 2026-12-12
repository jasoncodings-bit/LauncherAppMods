// Starts the app. Loaded last, so every view has registered itself and every global exists.
(() => {
  hydrateIcons();
  if (!views.has(state.filter)) state.filter = 'all';

  // Windows accent color for the "Windows" accent option; kept current while the app runs.
  lp.theme?.get?.().then((t) => { if (t && t.systemAccent) Theme.apply(Theme.current, t.systemAccent); }).catch(() => {});
  lp.theme?.onAccentChanged?.((hex) => Theme.apply(Theme.current, hex));

  load().then(() => loadMods());
})();
