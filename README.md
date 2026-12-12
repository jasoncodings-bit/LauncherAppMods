# Launchpad

A game launcher for Windows. Launchpad puts the games on your PC in one library (Steam, Epic Games, GOG, Ubisoft Connect, Steam shortcuts and anything you add yourself), tracks play time and manages mods.

![Launchpad icon](build/icon.png)

## Features

- Steam, Epic Games, GOG and Ubisoft Connect games are detected automatically, with official artwork. Any `.exe`, shortcut or script can be added by hand.
- Home: recently played games, this week's play time and mods for installed games.
- Stats: play time per day, an activity heatmap, top games, all-time records and library insights. Sessions are recorded for every source while Launchpad is running.
- Value: what each game cost against its play time (cost per hour, hours per dollar), with prices you enter or fill from Steam.
- Collections: drag games onto a collection in the sidebar, or use *Add to collection* from a game's menu.
- Command palette (`Ctrl K`) for launching games, switching views and running commands. `?` lists all shortcuts.
- Grid in three sizes or a sortable list. Filter by source and hide games.
- Game details: store description, screenshots, news and install information.
- Mods: browse, install, update and disable mods from a GitHub repository, with BepInEx setup and a config editor.
- Catalog games published in the same repository can be installed and played.
- Couch mode: fullscreen, controller-first interface (`F11`, or View + Menu on a controller).
- Tray icon, start with Windows, a global show/hide shortcut and automatic updates from GitHub releases.
- Accent color in Settings, or follow the Windows accent color.

## Development

Requirements: Node.js 20 or later on Windows.

```bash
npm install
npm start        # run from source
npm test         # main-process test suite (node:test)
npm run dist     # build release/Launchpad/Launchpad.exe
```

`npm run dist` copies the official, unmodified `electron.exe` and renames it, so Windows Smart App Control keeps trusting it. A downloaded build offers to install itself into `%LOCALAPPDATA%\Programs\Launchpad` on first run.

### Project layout

| Path | Contents |
|---|---|
| `main.js` | Main process: window, library scan, launching, IPC |
| `lib/` | Store scanners, running detection and activity log, collections, mods, updater, persistence |
| `preload.js` | The `window.api` bridge exposed to the renderer |
| `renderer/` | UI: plain JavaScript and CSS, no build step. `styles.css` holds the design tokens and shared components; each view has its own script and stylesheet |
| `test/` | Tests for main-process logic |
| `mods-repo-template/` | Starting point for a mods repository |

### Data

Settings, favorites, collections, play history and manually added games are stored in `%APPDATA%\launchpad\launcher-data.json`. Settings → About → Data folder opens it.

## Mods repository

Mods and catalog games come from a public GitHub repository (Settings → Mods). See [mods-repo-template/README.md](mods-repo-template/README.md) for the folder layout and `mod.json` format.
