![](header.png?raw=true)

# Sonic 2 Absolute for iPhone and the web

A WebAssembly build of [Team Forever](https://github.com/TeamForeverDev/Sonic2Absolute)'s engine for
**Sonic 2 Absolute 1.2.2**. Add it to your iPhone's home screen and it runs fullscreen like an app, and keeps working offline after the first
launch. It also runs in any modern desktop browser.

**Play: https://noahnininger.github.io/s2a-web/**

Looking for Sonic 1? **Sonic 1 Forever** has its own repo and site:
[NoahNininger/s1f-web](https://github.com/NoahNininger/s1f-web), playable at https://noahnininger.github.io/s1f-web/.

> **You need your own game files.** This repository and the website contain only the engine and a
> launcher page. No SEGA or Team Forever game data is included or hosted. You load a copy you own
> once, and it stays in your device's local storage.

## Install on iPhone

Requires iOS 16.4 or newer.

1. **Get two files onto your phone.** No compressing is needed.
   - The official **Sonic 2** Android app (`.apk`, package `com.sega.sonic2`). It provides the base game's
     `Data.rsdk.xmf`.
   - **`Sonic2Absolute_1.2.2_ModOnly.zip`** from [Team Forever's release](https://github.com/TeamForeverDev/Sonic2Absolute).
2. In **Safari**, open https://noahnininger.github.io/s2a-web/.
3. Tap **Share → Add to Home Screen**, then open the game from the new icon. Use the icon rather than
   the Safari tab: it runs fullscreen and its storage is kept.
4. Tap **Choose files…**, pick both files, then tap **Start**. Play in landscape.

The launcher extracts `Data.rsdk.xmf` from the APK and the `mods/` folder from the zip. It skips the
`.exe`, `.apk` and `.AppImage` builds inside the zip. Saves are kept on the device. To start over or swap
files, use **Manage game files** on the start screen.

## Controls

- **iPhone/iPad:** the game's own on-screen D-pad and buttons.
- **Desktop:** keyboard (arrow keys, A/S/D, Enter) or a game controller.

## What's different from the PC release

Team Forever's current engine is not open source, so this port is built on the public
[TeamForever-v4-1.3](https://github.com/ElspethThePict/TeamForever-v4-1.3) engine. It adds the script features
its games need, reconstructed from how their scripts use them (see
[`RSDKv4/ScriptForever.cpp`](RSDKv4/ScriptForever.cpp)). All of Sonic 2 Absolute 1.2.2's scripts compile
with it. Behaviour may differ from the official release in places.

Known gaps:
- Videos are skipped.
- 2P VS networking is unavailable.
- Discord status does nothing.
- Only one input player is supported.
- `HPZ/Pendulum.txt` is missing from Team Forever's 1.2.2 release itself, so that Hidden Palace object
  is absent here too.

## Building

The build runs on Linux or macOS with [Emscripten](https://emscripten.org). No Mac or Xcode is needed for the iPhone version.

```bash
git clone https://github.com/emscripten-core/emsdk.git ~/emsdk && ~/emsdk/emsdk install latest && ~/emsdk/emsdk activate latest
git submodule update --init dependencies/all/stb-image dependencies/all/tinyxml2 dependencies/all/theoraplay
web/build.sh      # builds every site into web/dist/<site>/
web/deploy.sh     # publishes web/dist/s2a-web/ to this repo's gh-pages branch
```

`web/tools/scriptcheck.sh <game folder>` compiles every stage's scripts and lists any the engine can't
handle. For Sonic 2 Absolute, the folder holds `Data.rsdk.xmf` and `mods/`. See
[`web/README.md`](web/README.md) for how the web build works.

This repo shares its engine code with [s1f-web](https://github.com/NoahNininger/s1f-web). For the
original build instructions (Windows, Linux, Mac, Android, Switch), see
[README-decompilation.md](README-decompilation.md).

## Credits

- **Original Retro Engine (RSDK):** Christian "Taxman" Whitehead
- **RSDKv4 decompilation:** Rubberduckycooly and RMGRich ([RSDKModding/RSDKv4-Decompilation](https://github.com/RSDKModding/RSDKv4-Decompilation))
- **Sonic 2 Absolute and its engine edits:** Team Forever ([TeamForeverDev](https://github.com/TeamForeverDev)), from [ElspethThePict/TeamForever-v4-1.3](https://github.com/ElspethThePict/TeamForever-v4-1.3)
- **Sonic the Hedgehog 2:** SEGA. Please support the official releases.

The web/iPhone port and Forever 1.5 compatibility layer are by Noah Nininger.

## License

Distributed under the [RSDKv3/v4 Decompilation Source Code License](LICENSE.md):
- **No commercial use.**
- **Keep the credits above.**
- **No game assets may be distributed.**

This project is unofficial and not affiliated with SEGA or Team Forever.
