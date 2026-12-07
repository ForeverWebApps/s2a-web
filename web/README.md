# Web / iOS home-screen build

A WebAssembly build of the engine that runs in any modern browser and can be installed on iOS with
Safari's **Share → Add to Home Screen**. One engine build serves several games, each published as its own
site from its own repo. `games.json` lists them, and `tools/make_pages.py` generates each site into
`web/dist/<site>/`: page, manifest, icons, service worker and a copy of the engine.

| Site folder | Repo | URL |
|---|---|---|
| `s1f-web` | ForeverWebApps/s1f-web (branch `web-port`) | https://foreverwebapps.github.io/s1f-web/ |
| `s2a-web` | ForeverWebApps/s2a-web (branch `main`) | https://foreverwebapps.github.io/s2a-web/ |

## Build

```bash
git clone https://github.com/emscripten-core/emsdk.git ~/emsdk && ~/emsdk/emsdk install latest && ~/emsdk/emsdk activate latest
git submodule update --init dependencies/all/stb-image dependencies/all/tinyxml2 dependencies/all/theoraplay
web/build.sh
```

The deployable sites are in `web/dist/<site>/`. Serve them from any static host over HTTPS (service workers
and home-screen installs need HTTPS; `localhost` is exempt for testing):

```bash
python3 -m http.server 8099 --directory web/dist     # then open /s1f-web/ or /s2a-web/
```

To publish to GitHub Pages, run this from a branch that tracks the site's repo. It builds everything and
pushes the folder that matches the repo name to that repo's `gh-pages` branch:

```bash
web/deploy.sh
```

After changing compile flags in `Makefile_cfgs/Platforms/Emscripten.cfg`, run `emmake make clean` first:
the Makefile doesn't track flag changes.

## How it works

- `launcher.js` mounts IndexedDB storage for the game (`/s1f` or `/s2a`; other games are linked to `/s1f/`,
  the engine's `BASE_PATH`) and asks for the game files once. They're stored on the device, never
  uploaded or hosted. Accepted files:
  - a game folder as a `.zip`
  - a mod-only `.zip` with a `mods/` folder
  - an official Android `.apk`, which supplies `assets/Data.rsdk.xmf`
  - loose `Data.rsdk`, `settings.ini` and save files
- The engine starts on a tap, because iOS only allows audio after a user gesture.
- `RSDKv4/Web.cpp` drives the game from `requestAnimationFrame`, locked to 60 updates a second, and flushes saves to
  IndexedDB after every save, settings or mod-config write.
- Touch devices get the mobile UI (virtual D-pad). Everything else gets the keyboard/controller UI.
  You can force either one with `Module.s1fDeviceType = "mobile" | "standard"` in `launcher.js`.

## Known gaps

- Video playback (`.ogv`) is stubbed out, because theoraplay needs threads, which need cross-origin-isolation headers. Neither Sonic 1 Forever 1.5.2 nor Sonic 2 Absolute 1.2.2 uses video, so this doesn't affect them.
- 2P VS networking is compiled out, because browsers have no raw sockets.
- There's no in-app mod manager yet. Only the files listed on the setup screen can be imported.

## Security notes

- Imported `.zip` files are untrusted. `launcher.js` rejects entry paths that could escape the game
  folder (`..`, `.`, empty segments, drive letters, control characters). It caps entry count and file
  sizes, and stops decompressing any entry that grows past its declared size (zip bombs).
- `?devdata=` only works on localhost and only for files on the same server. Repeat it to import several files.
- All GitHub Pages project sites under one account share an origin (`<user>.github.io`), so they can
  read each other's browser storage. That's acceptable here because the stored data is the player's own
  game files and saves, but a custom domain would isolate it.
