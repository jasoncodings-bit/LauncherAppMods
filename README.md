# Launchpad Mods

**[Download Launchpad](https://github.com/jasoncodings-bit/LauncherAppMods/releases/latest)**: extract the zip, run `Launchpad.exe` and click **Install**. No admin rights, Node or npm needed.

Mods for the Launchpad game launcher. Launchpad reads this repo, shows every mod in its **Mods** tab, says which game each mod is for, and installs or uninstalls it with one click.

## Adding a mod

1. Make a folder for the mod, e.g. `terraria-better-hud/`.
2. Put the mod's files in it, laid out exactly as they should end up inside the game's folder (starting at `installPath`, see below).
3. Add a `mod.json` that describes the mod.
4. Optional: add `thumbnail.png` (16:7 or 16:9 looks best). If there isn't one, Launchpad uses the game's art.

Folders can be nested, e.g. `terraria/better-hud/mod.json`. Any folder with a `mod.json` counts as a mod.

```
terraria-better-hud/
├── mod.json
├── thumbnail.png        ← preview image (not installed)
├── README.md            ← notes (not installed)
└── BetterHUD.dll        ← installed into <game folder>/<installPath>/BetterHUD.dll
```

## mod.json

```json
{
  "name": "Better HUD",
  "description": "Shows exact health and mana numbers and a cleaner minimap.",
  "game": "Terraria",
  "steamAppId": 105600,
  "version": "1.0.0",
  "author": "jason",
  "category": "UI",
  "tags": ["hud", "quality of life"],
  "loader": "BepInEx5",
  "installPath": "BepInEx/plugins"
}
```

| Field | Required | What it does |
|---|---|---|
| `name` | yes | The mod's name. |
| `description` | yes | What the mod does. Shown on the mod card. |
| `game` | yes | Which game the mod is for. Must match the game's name in Launchpad. |
| `steamAppId` | recommended | The game's Steam ID (the number in its store URL). Matches more reliably than the name. |
| `version` | recommended | When you raise this, Launchpad shows an **Update** button to people who have the mod installed. |
| `author` | no | Who made it. |
| `category` | no | A short label shown on the thumbnail, e.g. `Gameplay`, `Visual`, `UI`, `Audio`, `Cheats`. |
| `tags` | no | Extra keywords, also used for search. |
| `loader` | no | Set to `BepInEx5` for BepInEx plugins. If the game doesn't have BepInEx yet, Launchpad downloads and sets it up automatically (Unity Mono games only). |
| `requires` | no | Anything else the player needs first. Shown as a warning tag. |
| `installPath` | no | A folder inside the game's folder to install into. Leave it out to install into the game's main folder. |
| `files` | no | A list of the files to install. Leave it out to install everything in the folder except `mod.json`, the thumbnail and the README. |
| `image` | no | The preview image's file name, if it isn't called `thumbnail.png`. |
| `link` | no | A web page for the mod (`https://…`). Shows a **Website** button. |

## How installing works

- Files are downloaded into the game's install folder (plus `installPath`).
- If a file would overwrite one of the game's own files, Launchpad keeps a backup and restores it on uninstall.
- Launchpad refuses any path that would land outside the game's folder.
