// Launcher for the WebAssembly build: mounts persistent storage, gets the user's game data
// into it, sizes the canvas, and starts the engine as soon as the files are there. iOS only allows
// audio after a gesture, so the sound is switched on by the player's first tap or key press.
'use strict';

// Per-game settings, set by the page (build.sh generates one page per game from index.html)
var GAME = window.GAME || {};
GAME.storageDir = GAME.storageDir || '/s1f'; // IndexedDB storage, kept separate per game
GAME.enginePath = GAME.enginePath || '';     // where s1fs2a.js/.wasm live, relative to the page

// The engine always reads its files from here (BASE_PATH in Makefile_cfgs/Platforms/Emscripten.cfg).
// Games other than Sonic 1 keep their files in their own storage folder, linked to this path.
var GAME_DIR = '/s1f';

// Loose files the engine looks for at the top of GAME_DIR. Picked files are renamed to these exact names.
var ROOT_FILES = ['Data.rsdk', 'Data.rsdk.xmf', 'Data3.rsdk', 'Data4.rsdk', 'settings.ini', 'SData.bin', 'UData.bin'];
// Base-game data inside an official Android APK (an APK is a zip)
var APK_DATA_FILES = ['assets/Data.rsdk.xmf', 'assets/Data.rsdk'];
// Folders copied out of a .zip (everything else, e.g. .exe/.apk/.AppImage, is skipped to save space)
var ZIP_FOLDERS = ['data', 'scripts', 'mods', 'videos'];

// Limits for untrusted .zip files (Sonic 1 Forever unpacked is ~55MB in ~900 files)
var ZIP_MAX_ENTRIES   = 50000;
var ZIP_MAX_FILE      = 512 * 1024 * 1024;  // per file, uncompressed
var ZIP_MAX_TOTAL     = 1024 * 1024 * 1024; // whole import, uncompressed
var ZIP_MAX_PATH_DEPTH = 16;

var $ = function (id) { return document.getElementById(id); };
var canvas = $('canvas');
var engineStarted = false;

function setStatus(text) { $('status').textContent = text || ''; }

function showPanel(id) {
  ['setup', 'failed', 'closed'].forEach(function (p) { $(p).hidden = (p !== id); });
}

function fail(message) {
  console.error(message);
  $('error').textContent = String(message);
  setStatus('');
  showPanel('failed');
}

// ---------------------------------------------------------------------------------------------
// Persistent storage (IndexedDB via Emscripten's IDBFS)

var syncing = false, syncQueued = false, syncTimer = 0;

function syncToDisk(callback) {
  if (syncing) { syncQueued = true; if (callback) callback(); return; }
  syncing = true;
  FS.syncfs(false, function (err) {
    syncing = false;
    if (err) console.warn('Saving to storage failed:', err);
    if (syncQueued) { syncQueued = false; syncToDisk(); }
    if (callback) callback(err);
  });
}

// Debounced: the engine calls this after writing saves/settings, sometimes several in a row
function requestSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncToDisk, 300);
}

function fileExists(name) {
  return FS.analyzePath(GAME_DIR + '/' + name).exists;
}

// ---------------------------------------------------------------------------------------------
// Canvas sizing. The engine picks its width (240 lines tall, up to 500 wide) from gameArea(), so the
// picture has the same shape as the space it is shown in, and fitCanvas() then fills that space.

function safeInsets() {
  var cs = getComputedStyle(document.documentElement);
  function px(name) { return parseFloat(cs.getPropertyValue(name)) || 0; }
  return { top: px('--sat'), right: px('--sar'), bottom: px('--sab'), left: px('--sal') };
}

// The landscape area the game is shown in: the screen minus the notch sides (see #stage in index.html).
// Started in portrait, the phone will be turned, and the notch inset (top) then becomes a side inset.
function gameArea() {
  var w = window.innerWidth, h = window.innerHeight, i = safeInsets();
  if (w >= h) return { w: Math.max(1, w - i.left - i.right), h: h };
  return { w: Math.max(1, h - 2 * Math.max(i.top, i.bottom)), h: w };
}

function fitCanvas() {
  if (!canvas.width || !canvas.height) return;
  var stage = $('stage');
  var cs = getComputedStyle(stage);
  var availW = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  var availH = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  var sx = availW / canvas.width, sy = availH / canvas.height;
  // The engine's width is rounded (and capped at 576, 2.4:1), so the shapes can differ slightly. Within 5%,
  // stretch to fill exactly instead of leaving thin bars; otherwise keep the shape (e.g. in portrait).
  if (Math.abs(sx / sy - 1) > 0.05) sx = sy = Math.min(sx, sy);
  canvas.style.width = Math.floor(canvas.width * sx) + 'px';
  canvas.style.height = Math.floor(canvas.height * sy) + 'px';
}

window.addEventListener('resize', fitCanvas);
window.addEventListener('orientationchange', function () { setTimeout(fitCanvas, 300); });
// SDL resizes the canvas when the engine creates its window
new MutationObserver(fitCanvas).observe(canvas, { attributes: true, attributeFilter: ['width', 'height', 'style'] });

// ---------------------------------------------------------------------------------------------
// Data file setup

function canonicalName(fileName) {
  var lower = fileName.toLowerCase();
  for (var i = 0; i < ROOT_FILES.length; i++) {
    if (ROOT_FILES[i].toLowerCase() === lower) return ROOT_FILES[i];
  }
  return null;
}

// Game data is a packed Data.rsdk / Data.rsdk.xmf (from the official app) or an unpacked Data/ folder
function hasGameData() {
  return fileExists('Data.rsdk') || fileExists('Data.rsdk.xmf') || fileExists('Data/Game/GameConfig.bin');
}

function hasMods() {
  return fileExists('mods') && FS.readdir(GAME_DIR + '/mods').some(function (f) {
    return f !== '.' && f !== '..' && FS.isDir(FS.stat(GAME_DIR + '/mods/' + f).mode);
  });
}

// The folder name of Team Forever's own mod, as stored (case may differ from GAME.baseMod), or null
function baseModFolder() {
  if (!GAME.baseMod || !fileExists('mods')) return null;
  var found = null;
  FS.readdir(GAME_DIR + '/mods').forEach(function (f) {
    if (f.toLowerCase() === GAME.baseMod.toLowerCase() && fileExists('mods/' + f + '/mod.ini')) found = f;
  });
  return found;
}

// Team Forever's own mod (from a ModOnly zip). Mods the player added don't count as the game's files.
function hasBaseMod() {
  if (!GAME.baseMod) return hasMods();
  return fileExists('mods') && FS.readdir(GAME_DIR + '/mods').some(function (f) {
    return f.toLowerCase() === GAME.baseMod.toLowerCase() && fileExists('mods/' + f + '/mod.ini');
  });
}

function refreshFileStatus() {
  var rows = [
    { ok: hasGameData(), required: true,
      label: fileExists('Data.rsdk') ? 'Game data (Data.rsdk)' : fileExists('Data.rsdk.xmf') ? 'Game data (Data.rsdk.xmf)' :
             fileExists('Data/Game/GameConfig.bin') ? 'Game data (Data folder)' : 'Game data' },
    // Team Forever's files: a Scripts folder (installer output) or a mod (ModOnly zip). Without them the
    // base data alone would run the plain 2013 game, not the Forever / Absolute edition.
    { ok: fileExists('Scripts') || hasBaseMod(), required: true,
      label: (GAME.contentLabel || "Team Forever's files") +
             (hasBaseMod() ? ' (mod)' : fileExists('Scripts') ? ' (Scripts folder)' : '') },
    { ok: fileExists('settings.ini'), label: 'settings.ini' },
    { ok: fileExists('SData.bin'), label: 'Save file (SData.bin)' },
  ];
  var list = $('fileStatus');
  list.innerHTML = '';
  rows.forEach(function (r) {
    var li = document.createElement('li');
    li.className = r.ok ? 'ok' : (r.required ? 'missing' : '');
    li.textContent = (r.ok ? '✓ ' : (r.required ? '✗ ' : '– ')) + r.label;
    list.appendChild(li);
  });
  var ready = rows[0].ok && rows[1].ok;
  var dl = $('getModFiles');
  if (GAME.modDownload) {
    dl.hidden = rows[1].ok;
    dl.textContent = 'Get ' + (GAME.contentLabel || "Team Forever's files") + ' (' + Math.round(GAME.modDownload.size / 1048576) + ' MB)';
  }
  $('startFromSetup').disabled = !ready;
  refreshSaveTools();
  refreshWidthTools();
  refreshModList();
  return ready;
}

function mkdirs(path) {
  var parts = path.split('/').filter(Boolean), cur = '';
  parts.forEach(function (p) {
    cur += '/' + p;
    if (!FS.analyzePath(cur).exists) FS.mkdir(cur);
  });
}

// Minimal .zip reader (stored + deflate) using the browser's DecompressionStream (iOS 16.4+).
// iOS Safari can't pick folders, but the Files app can compress one into a .zip.
function readZipEntries(buf) {
  var view = new DataView(buf);
  var eocd = -1;
  for (var i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a valid .zip file.');
  var count = view.getUint16(eocd + 10, true);
  if (count > ZIP_MAX_ENTRIES) throw new Error('The .zip has too many files.');
  var offset = view.getUint32(eocd + 16, true);
  if (offset === 0xffffffff) throw new Error('ZIP64 archives are not supported. Make a zip under 4GB.');
  var decoder = new TextDecoder();
  var entries = [];
  for (var n = 0; n < count; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50) throw new Error('Corrupt .zip central directory.');
    var method = view.getUint16(offset + 10, true);
    var compSize = view.getUint32(offset + 20, true);
    var size = view.getUint32(offset + 24, true);
    var nameLen = view.getUint16(offset + 28, true);
    var extraLen = view.getUint16(offset + 30, true);
    var commentLen = view.getUint16(offset + 32, true);
    var localOffset = view.getUint32(offset + 42, true);
    var name = decoder.decode(new Uint8Array(buf, offset + 46, nameLen)).replace(/\\/g, '/');
    entries.push({ name: name, method: method, compSize: compSize, size: size, localOffset: localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZipEntryData(buf, entry) {
  var view = new DataView(buf);
  var lo = entry.localOffset;
  var dataStart = lo + 30 + view.getUint16(lo + 26, true) + view.getUint16(lo + 28, true);
  var raw = new Uint8Array(buf, dataStart, entry.compSize);
  if (entry.method === 0) {
    if (entry.compSize !== entry.size) return Promise.reject(new Error('Corrupt .zip entry: ' + entry.name));
    return Promise.resolve(raw);
  }
  if (entry.method !== 8) return Promise.reject(new Error('Unsupported compression in ' + entry.name));
  if (typeof DecompressionStream === 'undefined') return Promise.reject(new Error('This browser cannot unzip files (needs iOS 16.4 or newer).'));
  // Decompress in chunks and stop as soon as the output exceeds the size the zip declared,
  // so a crafted file can't expand without limit (a "zip bomb")
  var reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  var out = new Uint8Array(entry.size);
  var written = 0;
  function pump() {
    return reader.read().then(function (r) {
      if (r.done) {
        if (written !== entry.size) throw new Error('Corrupt .zip entry: ' + entry.name);
        return out;
      }
      if (written + r.value.length > entry.size) {
        reader.cancel();
        throw new Error('Corrupt .zip entry (larger than declared): ' + entry.name);
      }
      out.set(r.value, written);
      written += r.value.length;
      return pump();
    });
  }
  return pump();
}

// Turns a path from inside a zip into a safe path relative to GAME_DIR, or null to skip it.
// Rejects "..", ".", empty segments (absolute or doubled slashes), drive letters and control
// characters, so nothing can be written outside the game folder ("zip slip").
function safeRelativePath(rel) {
  if (!rel || rel.length > 1024) return null;
  var parts = rel.split('/');
  if (parts.length > ZIP_MAX_PATH_DEPTH) return null;
  for (var i = 0; i < parts.length; i++) {
    var seg = parts[i];
    if (seg === '' || seg === '.' || seg === '..' || seg.length > 255) return null;
    if (/[\x00-\x1f:]/.test(seg)) return null;
  }
  return parts.join('/');
}

function importZip(buf) {
  var entries = readZipEntries(buf).filter(function (e) {
    return !/\/$/.test(e.name) && !/(^|\/)(__MACOSX|\.DS_Store)/.test(e.name);
  });

  // Find the folder that holds the game (zips usually wrap everything in one top-level folder).
  // It's marked by game data (Data/ or Data.rsdk[.xmf]) or by a mods/ folder (e.g. a "ModOnly" release).
  var prefix = null;
  entries.forEach(function (e) {
    var m = /^(.*?)(data\/game\/gameconfig\.bin|data\.rsdk(\.xmf)?|mods\/modconfig\.ini|mods\/[^\/]+\/mod\.ini)$/i.exec(e.name);
    if (m && (prefix === null || m[1].length < prefix.length)) prefix = m[1];
  });
  if (prefix === null) throw new Error('No game files found in the .zip (expected a Data folder, Data.rsdk or a mods folder).');

  var unsafe = 0;
  var wanted = entries.filter(function (e) {
    if (e.name.indexOf(prefix) !== 0) return false;
    var rel = safeRelativePath(e.name.slice(prefix.length));
    if (rel === null) { unsafe++; return false; }
    var first = rel.split('/')[0].toLowerCase();
    // The engine looks for "mods/" in lower case
    if (first === 'mods') rel = 'mods' + rel.slice(4);
    e.rel = rel.indexOf('/') >= 0 ? rel : canonicalName(rel);
    return rel.indexOf('/') >= 0 ? ZIP_FOLDERS.indexOf(first) >= 0 : e.rel !== null;
  });
  if (unsafe) console.warn('Skipped ' + unsafe + ' .zip entries with unsafe paths');

  var total = 0;
  wanted.forEach(function (e) {
    if (e.size > ZIP_MAX_FILE) throw new Error('A file in the .zip is too large: ' + e.name);
    total += e.size;
  });
  if (total > ZIP_MAX_TOTAL) throw new Error('The .zip is too large to import (over 1GB unpacked).');

  var done = 0;
  var chain = Promise.resolve();
  wanted.forEach(function (e) {
    chain = chain.then(function () {
      return readZipEntryData(buf, e).then(function (data) {
        var path = GAME_DIR + '/' + e.rel;
        mkdirs(path.slice(0, path.lastIndexOf('/')));
        FS.writeFile(path, data);
        if (++done % 25 === 0 || done === wanted.length) setStatus('Unpacking… ' + done + ' / ' + wanted.length);
      });
    });
  });
  return chain;
}

// Pulls the base game's Data.rsdk(.xmf) out of an official Android APK
// The Sonic 1 and Sonic 2 apps hold the same kind of data file, and Team Forever's files include every
// stage, so the wrong app still runs: just without the other game's music (zone themes go silent).
// The package name in AndroidManifest.xml (binary XML, UTF-16 or UTF-8 strings) tells them apart.
var APK_GAMES = { 'com.sega.sonic1': 'Sonic 1', 'com.sega.sonic2': 'Sonic 2' };
function checkApkGame(buf, entries, fileName) {
  var manifest = entries.filter(function (e) { return e.name === 'AndroidManifest.xml'; })[0];
  if (!GAME.apkPackage || !manifest || manifest.size > 4 * 1024 * 1024) return Promise.resolve();
  return readZipEntryData(buf, manifest).then(function (data) {
    var text = new TextDecoder('utf-16le').decode(data) + new TextDecoder('utf-8').decode(data);
    var m = text.match(/com\.sega\.sonic[12]/);
    if (!m || m[0] === GAME.apkPackage) return; // unknown versions are let through
    throw new Error(fileName + ' is the ' + APK_GAMES[m[0]] + ' app. ' + (GAME.title || document.title) +
                    ' needs the ' + APK_GAMES[GAME.apkPackage] + ' app instead.');
  });
}

function importApk(buf, fileName) {
  var entries = readZipEntries(buf);
  var found = null;
  APK_DATA_FILES.forEach(function (n) {
    if (!found) found = entries.filter(function (e) { return e.name === n; })[0] || null;
  });
  if (!found) throw new Error(fileName + ' does not contain game data (assets/Data.rsdk.xmf). Is it the official app?');
  if (found.size > ZIP_MAX_FILE) throw new Error('The game data in ' + fileName + ' is too large.');
  setStatus('Copying game data from ' + fileName + '…');
  return checkApkGame(buf, entries, fileName).then(function () {
    return readZipEntryData(buf, found);
  }).then(function (data) {
    FS.writeFile(GAME_DIR + '/' + found.name.slice('assets/'.length), data);
  });
}

// Team Forever's ModOnly zip, downloaded by the player's browser straight from Team Forever's GitHub
// (pinned to one commit, checked against a SHA-256). Nothing of theirs is hosted on this site.
function downloadModFiles() {
  var d = GAME.modDownload;
  var btn = $('getModFiles');
  btn.disabled = true;
  setStatus('Downloading ' + d.name + ' from Team Forever…');
  return fetch(d.url, { cache: 'no-store' }).then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var total = d.size, got = 0, chunks = [];
    var reader = r.body.getReader();
    function pump() {
      return reader.read().then(function (x) {
        if (x.done) return new Blob(chunks).arrayBuffer();
        chunks.push(x.value);
        got += x.value.length;
        if (got > total * 1.05) throw new Error('download is larger than expected');
        setStatus('Downloading from Team Forever… ' + Math.floor(got * 100 / total) + '%');
        return pump();
      });
    }
    return pump();
  }).then(function (buf) {
    setStatus('Checking the download…');
    return crypto.subtle.digest('SHA-256', buf).then(function (h) {
      var hex = Array.prototype.map.call(new Uint8Array(h), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      if (hex !== d.sha256) throw new Error('the file from Team Forever has changed, so it was not used');
      return importFiles([new File([buf], d.name)]);
    });
  }).then(startIfReady).catch(function (e) {
    setStatus('Could not get Team Forever\'s files automatically (' + (e.message || e) + '). ' +
              'Download ' + d.name + ' from Team Forever\'s GitHub and choose it with Choose files… instead.');
  }).then(function () { btn.disabled = false; });
}

function importFiles(fileList) {
  var files = Array.prototype.slice.call(fileList);
  var skipped = [];
  var chain = Promise.resolve();
  files.forEach(function (file) {
    var isZip = /\.zip$/i.test(file.name);
    var isApk = /\.apk$/i.test(file.name);
    var target = (isZip || isApk) ? null : canonicalName(file.name);
    if (!isZip && !isApk && !target) { skipped.push(file.name); return; }
    chain = chain.then(function () {
      setStatus('Reading ' + file.name + '…');
      return file.arrayBuffer().then(function (buf) {
        if (isApk) return importApk(buf, file.name);
        if (isZip) return isSingleModZip(buf) ? installModZip(buf, file.name) : importZip(buf);
        FS.writeFile(GAME_DIR + '/' + target, new Uint8Array(buf));
      });
    });
  });
  return chain.then(function () {
    return new Promise(function (resolve) {
      setStatus('Saving to device storage…');
      syncToDisk(function (err) {
        setStatus(err ? 'Could not save to device storage; files will be lost on reload.' :
                  skipped.length ? 'Ignored (not a game file): ' + skipped.join(', ') : '');
        resolve();
      });
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Save file: export / import SData.bin, the same file the PC and Android versions use

var SAVE_SIZE = 32768; // 8192 little-endian ints (saveRAM)

function refreshSaveTools() {
  $('saveTools').hidden = !hasGameData();
  $('exportSave').disabled = !fileExists('SData.bin');
}

function exportSave() {
  var data = FS.readFile(GAME_DIR + '/SData.bin');
  var file = new File([data], 'SData.bin', { type: 'application/octet-stream' });
  // Phones: the share sheet (Save to Files, AirDrop, Drive…). Computers: a normal download.
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: (GAME.title || document.title) + ' save' }).catch(function () {});
    return;
  }
  var a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = 'SData.bin';
  document.body.appendChild(a);
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function importSave(file) {
  if (!file) return;
  if (file.size !== SAVE_SIZE) {
    setStatus(file.name + ' is not a save file (SData.bin is exactly 32 KB).');
    return;
  }
  if (fileExists('SData.bin') && !confirm('Replace the save on this device with ' + file.name + '? Your current progress will be lost.')) return;
  file.arrayBuffer().then(function (buf) {
    FS.writeFile(GAME_DIR + '/SData.bin', new Uint8Array(buf));
    syncToDisk(function (err) {
      setStatus(err ? 'Could not save to device storage.' : 'Save imported.');
      refreshFileStatus();
    });
  }).catch(fail);
}

// ---------------------------------------------------------------------------------------------
// Screen width. The game fits its width to the screen unless the player picks one in its options,
// which the engine keeps in settings.ini as [Web] ScreenWidth (0 = fit the screen).

function pickedScreenWidth() {
  if (!fileExists('settings.ini')) return 0;
  var section = '', width = 0;
  FS.readFile(GAME_DIR + '/settings.ini', { encoding: 'utf8' }).split(/\r?\n/).forEach(function (line) {
    var sec = /^\s*\[(.*)\]\s*$/.exec(line);
    if (sec) { section = sec[1].toLowerCase(); return; }
    var m = /^\s*ScreenWidth\s*=\s*(\d+)/i.exec(line);
    if (section === 'web' && m) width = parseInt(m[1], 10);
  });
  return width;
}

function refreshWidthTools() {
  var w = pickedScreenWidth();
  $('widthTools').hidden = !w;
  $('widthText').textContent = 'Set to ' + w + ' in the game\'s options. Fit to screen fills your whole screen again.';
}

function fitScreenWidth() {
  var p = GAME_DIR + '/settings.ini', section = '';
  var text = FS.readFile(p, { encoding: 'utf8' }).split(/\r?\n/).map(function (line) {
    var sec = /^\s*\[(.*)\]\s*$/.exec(line);
    if (sec) section = sec[1].toLowerCase();
    else if (section === 'web' && /^\s*ScreenWidth\s*=/i.test(line)) return 'ScreenWidth=0';
    return line;
  }).join('\r\n');
  FS.writeFile(p, text);
  syncToDisk(function (err) {
    setStatus(err ? 'Could not save to device storage.' : 'The game will fill the screen.');
    refreshFileStatus();
  });
}

$('fitWidth').addEventListener('click', fitScreenWidth);

// ---------------------------------------------------------------------------------------------
// Mods. The engine loads every folder in mods/ that has a mod.ini, and mods/modconfig.ini lists which are
// switched on, in priority order (the first mod with a file wins). The game's own Team Forever mod
// (GAME.baseMod) is always kept on.

var MODS_DIR = GAME_DIR + '/mods';

function readModConfig() {
  var list = [], p = MODS_DIR + '/modconfig.ini';
  if (!FS.analyzePath(p).exists) return list;
  var inMods = false;
  FS.readFile(p, { encoding: 'utf8' }).split(/\r?\n/).forEach(function (line) {
    line = line.trim();
    if (/^\[.*\]$/.test(line)) { inMods = line.toLowerCase() === '[mods]'; return; }
    var i = line.indexOf('=');
    if (inMods && i > 0) list.push({ folder: line.slice(0, i).trim(), active: /^true$/i.test(line.slice(i + 1).trim()) });
  });
  return list;
}

function writeModConfig(list) {
  mkdirs(MODS_DIR);
  FS.writeFile(MODS_DIR + '/modconfig.ini', '\r\n[mods]\r\n' + list.map(function (m) {
    return m.folder + '=' + (m.active ? 'true' : 'false') + '\r\n';
  }).join(''));
}

function modInfo(folder) {
  var info = { folder: folder, name: folder, version: '', author: '' };
  var p = MODS_DIR + '/' + folder + '/mod.ini';
  if (!FS.analyzePath(p).exists) return null;
  FS.readFile(p, { encoding: 'utf8' }).split(/\r?\n/).forEach(function (line) {
    var m = /^\s*(Name|Version|Author)\s*=\s*(.*?)\s*$/i.exec(line);
    if (m && m[2]) info[m[1].toLowerCase()] = m[2];
  });
  return info;
}

// Installed mods in the order the engine uses: modconfig.ini's list, with folders it doesn't list
// in front (switched off), as the engine does
function listMods() {
  if (!fileExists('mods')) return [];
  var config = readModConfig().filter(function (m) { return modInfo(m.folder); });
  var known = config.map(function (m) { return m.folder; });
  FS.readdir(MODS_DIR).forEach(function (f) {
    if (f === '.' || f === '..' || known.indexOf(f) >= 0) return;
    if (FS.isDir(FS.stat(MODS_DIR + '/' + f).mode) && modInfo(f)) config.unshift({ folder: f, active: false });
  });
  return config;
}

function isBaseMod(folder) { return !!GAME.baseMod && folder.toLowerCase() === GAME.baseMod.toLowerCase(); }

function refreshModList() {
  var mods = listMods();
  $('modTools').hidden = !hasGameData() && !mods.length;
  var ul = $('modList');
  ul.innerHTML = '';
  mods.forEach(function (m) {
    var info = modInfo(m.folder);
    var li = document.createElement('li');
    var label = document.createElement('label');
    var box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = m.active || isBaseMod(m.folder);
    box.disabled = isBaseMod(m.folder);
    box.addEventListener('change', function () { setModActive(m.folder, box.checked); });
    var text = document.createElement('span');
    text.textContent = info.name + (info.version ? ' ' + info.version : '');
    var sub = document.createElement('small');
    sub.textContent = isBaseMod(m.folder) ? 'Required' : (info.author ? 'by ' + info.author : '');
    label.appendChild(box); label.appendChild(text); label.appendChild(sub);
    li.appendChild(label);
    if (!isBaseMod(m.folder)) {
      var rm = document.createElement('button');
      rm.type = 'button'; rm.className = 'remove'; rm.textContent = 'Remove';
      rm.addEventListener('click', function () { removeMod(m.folder, info.name); });
      li.appendChild(rm);
    }
    ul.appendChild(li);
  });
  $('modsEmpty').hidden = mods.some(function (m) { return !isBaseMod(m.folder); });
}

function saveModsAndRefresh(message) {
  syncToDisk(function (err) {
    setStatus(err ? 'Could not save to device storage.' : message);
    refreshFileStatus();
  });
}

function setModActive(folder, active) {
  var list = listMods();
  list.forEach(function (m) { if (m.folder === folder) m.active = active; });
  writeModConfig(list);
  saveModsAndRefresh('');
}

function rmrf(path) {
  if (FS.isDir(FS.stat(path).mode)) {
    FS.readdir(path).forEach(function (f) { if (f !== '.' && f !== '..') rmrf(path + '/' + f); });
    FS.rmdir(path);
  } else {
    FS.unlink(path);
  }
}

function removeMod(folder, name) {
  if (!confirm('Remove ' + name + ' from this device?')) return;
  rmrf(MODS_DIR + '/' + folder);
  writeModConfig(listMods().filter(function (m) { return m.folder !== folder; }));
  saveModsAndRefresh(name + ' removed.');
}

// A zip holding one mod: a mod.ini that isn't inside a mods/ folder (a game or "ModOnly" zip has mods/X/mod.ini)
function findModIni(entries) {
  var best = null;
  entries.forEach(function (e) {
    if (!/(^|\/)mod\.ini$/i.test(e.name) || /(^|\/)mods\//i.test(e.name) || /(^|\/)__MACOSX\//.test(e.name)) return;
    if (!best || e.name.split('/').length < best.name.split('/').length) best = e;
  });
  return best;
}

function isSingleModZip(buf) { return !!findModIni(readZipEntries(buf)); }

function installModZip(buf, fileName) {
  var entries = readZipEntries(buf).filter(function (e) {
    return !/\/$/.test(e.name) && !/(^|\/)(__MACOSX|\.DS_Store)/.test(e.name);
  });
  var ini = findModIni(entries);
  var prefix = ini.name.slice(0, ini.name.length - 'mod.ini'.length);
  // The mod's folder name: the folder holding mod.ini, or the zip's name when mod.ini is at the top
  var folder = prefix ? prefix.replace(/\/$/, '').split('/').pop() : fileName.replace(/\.zip$/i, '');
  folder = folder.replace(/[\x00-\x1f\/\\:=\[\]]/g, '').trim();
  if (!folder || folder === '.' || folder === '..') folder = 'Mod';
  if (isBaseMod(folder)) throw new Error(fileName + ' is ' + GAME.baseMod + ' itself. Use Choose files… to replace the game\'s files.');

  var unsafe = 0, total = 0;
  var wanted = entries.filter(function (e) {
    if (e.name.indexOf(prefix) !== 0) return false;
    e.rel = safeRelativePath(e.name.slice(prefix.length));
    if (e.rel === null) { unsafe++; return false; }
    if (e.size > ZIP_MAX_FILE) throw new Error('A file in the .zip is too large: ' + e.name);
    total += e.size;
    return true;
  });
  if (unsafe) console.warn('Skipped ' + unsafe + ' .zip entries with unsafe paths');
  if (total > ZIP_MAX_TOTAL) throw new Error('The .zip is too large to import (over 1GB unpacked).');

  var dir = MODS_DIR + '/' + folder;
  if (FS.analyzePath(dir).exists) rmrf(dir); // reinstalling or updating a mod replaces it
  var done = 0, chain = Promise.resolve();
  wanted.forEach(function (e) {
    chain = chain.then(function () {
      return readZipEntryData(buf, e).then(function (data) {
        var path = dir + '/' + e.rel;
        mkdirs(path.slice(0, path.lastIndexOf('/')));
        FS.writeFile(path, data);
        if (++done % 25 === 0 || done === wanted.length) setStatus('Installing mod… ' + done + ' / ' + wanted.length);
      });
    });
  });
  return chain.then(function () {
    // New mods go first (highest priority) and are switched on
    var list = listMods().filter(function (m) { return m.folder !== folder; });
    list.unshift({ folder: folder, active: true });
    writeModConfig(list);
  });
}

$('exportSave').addEventListener('click', exportSave);
$('importSave').addEventListener('click', function () { $('saveInput').click(); });
$('saveInput').addEventListener('change', function (e) { importSave(e.target.files[0]); e.target.value = ''; });
$('addMod').addEventListener('click', function () { $('modInput').click(); });
$('modInput').addEventListener('change', function (e) {
  var files = Array.prototype.filter.call(e.target.files, function (f) { return /\.zip$/i.test(f.name); });
  e.target.value = '';
  var chain = Promise.resolve();
  files.forEach(function (f) {
    chain = chain.then(function () {
      setStatus('Reading ' + f.name + '…');
      return f.arrayBuffer().then(function (buf) {
        if (!isSingleModZip(buf)) throw new Error(f.name + ' is not a mod (no mod.ini inside).');
        return installModZip(buf, f.name);
      });
    });
  });
  chain.then(function () { saveModsAndRefresh(files.length ? 'Mod installed. It will load when the game starts.' : ''); })
       .catch(function (err) { setStatus(String(err.message || err)); refreshFileStatus(); });
});

// ---------------------------------------------------------------------------------------------
// Files missing from Team Forever's release (games.json game.extraFiles). Like the "Get files" download,
// the player's browser fetches each from its public source, pinned to one version and checked against a
// SHA-256, applies the listed exact text replacements, and adds it to the player's own copy of the game.
// Skipped when the file is already there (e.g. a future release includes it), and retried next launch if
// the device is offline.

function extraFileTarget(f) {
  var mod = baseModFolder();
  if (mod) return 'mods/' + mod + '/' + f.path;
  if (fileExists('Scripts') && /^Data\/Scripts\//.test(f.path)) return f.path.replace(/^Data\//, ''); // installer folder
  return null;
}

function fetchWithTimeout(url, ms) {
  var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, ms) : 0;
  return fetch(url, { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
    .then(function (r) { clearTimeout(timer); return r; }, function (e) { clearTimeout(timer); throw e; });
}

function addExtraFiles() {
  var wanted = (GAME.extraFiles || []).filter(function (f) {
    var t = extraFileTarget(f);
    return t && !fileExists(t);
  });
  if (!wanted.length) return Promise.resolve();
  var added = 0;
  var chain = Promise.resolve();
  wanted.forEach(function (f) {
    chain = chain.then(function () {
      setStatus('Adding a file missing from ' + (GAME.contentLabel || "Team Forever's files") + '…');
      return fetchWithTimeout(f.url, 8000).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.arrayBuffer();
      }).then(function (buf) {
        if (buf.byteLength !== f.size) throw new Error('unexpected size');
        return crypto.subtle.digest('SHA-256', buf).then(function (h) {
          var hex = Array.prototype.map.call(new Uint8Array(h), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
          if (hex !== f.sha256) throw new Error('the file has changed, so it was not used');
          var text = new TextDecoder().decode(buf);
          (f.replace || []).forEach(function (pair) {
            if (text.split(pair[0]).length !== 2) throw new Error('unexpected contents');
            text = text.replace(pair[0], pair[1]);
          });
          var path = GAME_DIR + '/' + extraFileTarget(f);
          mkdirs(path.slice(0, path.lastIndexOf('/')));
          FS.writeFile(path, text);
          added++;
        });
      }).catch(function (e) { console.warn('Could not add ' + f.path + ': ' + (e.message || e)); });
    });
  });
  return chain.then(function () {
    setStatus('');
    if (added) return new Promise(function (resolve) { syncToDisk(function () { resolve(); }); });
  });
}

// iOS greys out files whose type it doesn't know (.apk, .rsdk, .xmf…) when the picker has an accept
// filter, so there it shows every file; importFiles skips anything that isn't a game file.
if (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))
  $('fileInput').removeAttribute('accept');
$('pickFiles').addEventListener('click', function () { $('fileInput').click(); });
$('getModFiles').addEventListener('click', downloadModFiles);
$('fileInput').addEventListener('change', function (e) {
  importFiles(e.target.files).then(startIfReady).catch(fail);
  e.target.value = '';
});
$('startFromSetup').addEventListener('click', function () { enterFullscreenOnce(); addExtraFiles().then(startEngine); });

// ---------------------------------------------------------------------------------------------
// Engine start

// The file screen is opened by reloading this same page with a flag, not by going to another address:
// iOS keeps the previous page (and its running engine) in memory when navigating to a new URL, and the
// new page's engine then fails to start, leaving a black screen. index.html?files also still works.
var openFilesRequested = new URLSearchParams(location.search).has('files');
var openFilesSection = new URLSearchParams(location.search).get('files') || ''; // e.g. "mods": scroll there
try {
  var requested = sessionStorage.getItem('openFiles');
  if (requested) { openFilesRequested = true; if (requested !== '1') openFilesSection = requested; }
  sessionStorage.removeItem('openFiles');
} catch (e) {}

var openingFiles = false;
function openFileManager(section) {
  if (openingFiles) return; // the game's Mods entry asks every frame until the page reloads
  openingFiles = true;
  section = typeof section === 'string' ? section : '';
  function reload() {
    try { sessionStorage.setItem('openFiles', section || '1'); } catch (e) { location.href = '?files' + (section ? '=' + section : ''); return; }
    location.reload();
  }
  if (engineStarted) syncToDisk(reload); else reload(); // keep the latest save
}
$('changeFiles').addEventListener('click', function () { openFileManager('mods'); });
// Sonic 2 Absolute's built-in mod list only leaves with B, which phones don't have there. Act on the
// touch itself: the page blocks touchmove (no scrolling or bounce while playing), and on iPhone a tap
// that moves even slightly then never becomes a click.
function modMenuBack(e) {
  e.preventDefault();
  e.stopPropagation();
  if (!$('modBack').hidden) Module.s1fModMenuBack = 1;
}
$('modBack').addEventListener('touchend', modMenuBack, { passive: false });
$('modBack').addEventListener('click', modMenuBack);

// Shown when the engine can't find GAME.dataCheckFile at launch: the game files came from the other game's
// official app (accepted before 1.0.39). The game still runs, but without most of its music.
function onButton(id, fn) {
  function handler(e) { e.preventDefault(); e.stopPropagation(); fn(); }
  $(id).addEventListener('touchend', handler, { passive: false }); // iOS: no click after the page's touchmove block
  $(id).addEventListener('click', handler);
}
onButton('wrongDataFix', function () { $('wrongData').hidden = true; openFileManager(); });
onButton('wrongDataClose', function () { $('wrongData').hidden = true; });
function onWrongData() {
  var want = APK_GAMES[GAME.apkPackage] || 'official';
  $('wrongDataText').textContent = 'These game files seem to be from the wrong app, so most music will be silent. ' +
    (GAME.title || document.title) + ' needs the ' + want + ' app.';
  $('wrongData').hidden = false;
}

// Start the game as soon as both required files are present, without waiting for a Play tap,
// unless the file screen was asked for.
function startIfReady() {
  if (!refreshFileStatus() || openFilesRequested) return;
  addExtraFiles().then(startEngine);
}

function startEngine() {
  if (engineStarted) return;
  engineStarted = true;
  showPanel(null);
  setStatus('');
  canvas.focus();
  // Loose (unpacked) data is opened with relative paths like "Data/Game/GameConfig.bin",
  // as if the game was launched from its own folder.
  FS.chdir(GAME_DIR);
  try {
    Module.callMain([]);
  } catch (e) {
    // emscripten_set_main_loop(..., 1) unwinds main() with this on purpose
    if (e !== 'unwind' && !(e && e.name === 'ExitStatus')) fail(e);
  }
}

// Local testing only: index.html?devdata=<url of a .zip> imports game data without a file dialog.
// Ignored on any non-localhost host so a deployed copy can't be pointed at someone else's files.
// Repeat the parameter for several files (e.g. a base-game APK plus a mod zip).
function devImport() {
  var urls = new URLSearchParams(location.search).getAll('devdata');
  if (!urls.length || !/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return Promise.resolve();
  for (var i = 0; i < urls.length; i++) {
    if (new URL(urls[i], location.href).origin !== location.origin) return Promise.reject(new Error('devdata must be on this server'));
  }
  setStatus('Dev: importing ' + urls.join(', ') + '…');
  return Promise.all(urls.map(function (url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + url);
      return r.blob();
    }).then(function (blob) { return new File([blob], url.split('/').pop()); });
  })).then(importFiles);
}

function onRuntimeReady() {
  setStatus('');
  devImport().then(showStartScreen).catch(fail);
}

function showStartScreen() {
  setStatus('');
  document.querySelectorAll('.port-version').forEach(function (el) { el.textContent = GAME.version ? 'Port v' + GAME.version : ''; });
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  // On launch, pick up a newly deployed version before the game starts, so players never have to
  // reinstall or relaunch twice. Offline or with no update this only adds a moment.
  setStatus('Checking for updates…');
  applyUpdateIfAny().then(function (updating) {
    if (updating) return; // the page reloads into the new version
    setStatus('');
    showPanel('setup');
    startIfReady();
    if (openFilesRequested && openFilesSection === 'mods') $('modTools').scrollIntoView({ block: 'start' });
  });
}

// ---------------------------------------------------------------------------------------------
// Emscripten Module config. Must exist before the engine script loads.

var Module = {
  canvas: canvas,
  print: function (t) { console.log(t); },
  printErr: function (t) { console.warn(t); },
  setStatus: function (t) { if (!engineStarted) setStatus(t); },

  locateFile: function (path) { return GAME.enginePath + path; },

  preRun: [function () {
    FS.mkdir(GAME.storageDir);
    FS.mount(IDBFS, {}, GAME.storageDir); // global from the engine script (linked with -lidbfs.js)
    if (GAME.storageDir !== GAME_DIR) FS.symlink(GAME.storageDir, GAME_DIR);
    Module.addRunDependency('idbfs');
    FS.syncfs(true, function (err) {
      if (err) console.warn('Loading from storage failed:', err);
      Module.removeRunDependency('idbfs');
    });
  }],
  onRuntimeInitialized: onRuntimeReady,
  onAbort: function (what) { fail('The game crashed: ' + what); },

  // Called from Web.cpp / Drawing.cpp
  s1fRequestSync: requestSync,
  s1fGameArea: gameArea,
  s1fOpenModManager: function () { openFileManager('mods'); },
  // The "Mods & files" button shows only on the game's own mod list (Sonic 1 Forever's Main menu > Mods)
  // on is 1 on Sonic 1 Forever's Mods screen, 2 on Sonic 2 Absolute's built-in mod list (which also gets Back)
  s1fOnModScreen: function (on) {
    $('changeFiles').hidden = !on;
    $('modBack').hidden = on !== 2;
    Module.s1fModMenuBack = 0; // drop a stray tap from before, so the list doesn't close as it opens
  },
  s1fSetFullscreen: function (on) {
    var el = document.documentElement;
    try {
      if (on && !document.fullscreenElement && el.requestFullscreen) el.requestFullscreen().catch(function () {});
      else if (!on && document.fullscreenElement) document.exitFullscreen();
    } catch (e) { /* not allowed without a gesture, or unsupported (iPhone) */ }
  },
  // Exit on the main menu: save, then close the tab or app. Browsers only let a page close itself in
  // some cases (not an iPhone home screen app, nor a tab with history), so otherwise say how to close it.
  s1fOnExit: function () {
    setStatus('');
    $('changeFiles').hidden = true;
    $('modBack').hidden = true;
    $('wrongData').hidden = true;
    clearTimeout(syncTimer);
    syncToDisk(function () {
      try { window.close(); } catch (e) {}
      setTimeout(function () {
        var app = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
        $('closedHint').textContent = app
          ? 'Your progress is saved. Swipe up from the bottom of the screen to close the app.'
          : 'Your progress is saved. You can close this tab.';
        showPanel('closed');
      }, 300);
    });
  },
  s1fDataCheckFile: GAME.dataCheckFile || '',
  s1fOnWrongData: onWrongData,
  s1fOnStartFailed: function () {
    fail('The game data could not be loaded. Choose your game files again with "Manage game files".');
  },
};

// Flush saves when the app is backgrounded or closed (iOS may kill it without warning)
document.addEventListener('visibilitychange', function () { if (document.hidden && engineStarted) syncToDisk(); });
window.addEventListener('pagehide', function () { if (engineStarted) syncToDisk(); });

// The game may start before any tap, so its audio starts out suspended. SDL resumes it on touchstart,
// which iOS doesn't accept as a gesture for audio, so also resume it on the first touchend, click or key.
['touchend', 'click', 'keydown'].forEach(function (type) {
  document.addEventListener(type, function (e) {
    var ctx = Module.SDL2 && Module.SDL2.audioContext;
    if (ctx && ctx.state !== 'running') ctx.resume();
    if (engineStarted && !(e.target && e.target.closest && e.target.closest('button'))) enterFullscreenOnce();
  }, true);
});

// In a browser tab, go fullscreen on the first tap or key press in the game (browsers only allow it
// from a gesture, and the game may start on its own). Only once, so leaving fullscreen (Esc) sticks.
// Home screen apps are already fullscreen; iPhone Safari has no fullscreen for pages, so nothing happens there.
var fullscreenTried = false;
function enterFullscreenOnce() {
  if (fullscreenTried) return;
  fullscreenTried = true;
  if (navigator.standalone || matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches) return;
  if (document.fullscreenElement || document.webkitFullscreenElement) return;
  var el = document.documentElement;
  try {
    if (el.requestFullscreen) el.requestFullscreen({ navigationUI: 'hide' }).catch(function () {});
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  } catch (e) {}
}

// Stop iOS rubber-banding / pinch zoom while playing
document.addEventListener('touchmove', function (e) { if (engineStarted) e.preventDefault(); }, { passive: false });
document.addEventListener('gesturestart', function (e) { e.preventDefault(); });

// ---------------------------------------------------------------------------------------------
// Updates. Every deploy gets a new build ID in sw.js, which makes the browser install a new service
// worker; sw.js activates it straight away (skipWaiting + clients.claim), which fires controllerchange here.

var hadController = 'serviceWorker' in navigator && !!navigator.serviceWorker.controller;
var swRegistration = ('serviceWorker' in navigator && location.protocol !== 'file:') ?
  navigator.serviceWorker.register('sw.js').catch(function (e) { console.warn('Service worker failed:', e); return null; }) :
  Promise.resolve(null);

// Resolves true if a new version took over and the page is reloading into it, false otherwise.
function applyUpdateIfAny() {
  // First visit: the service worker is only now being installed, so this page is already the newest version
  if (!hadController) return Promise.resolve(false);
  // Don't loop if a reload just happened (e.g. a deploy landed twice in a row)
  try { if (Date.now() - Number(sessionStorage.getItem('updatedAt') || 0) < 15000) return Promise.resolve(false); } catch (e) {}
  return new Promise(function (resolve) {
    var done = false;
    function finish(updated) {
      if (done) return;
      done = true;
      if (updated) {
        try {
          sessionStorage.setItem('updatedAt', String(Date.now()));
          if (openFilesRequested) sessionStorage.setItem('openFiles', openFilesSection || '1'); // still open the file screen after updating
        } catch (e) {}
        setStatus('Updating…');
        location.reload();
      }
      resolve(updated);
    }
    navigator.serviceWorker.addEventListener('controllerchange', function () { finish(true); });
    var timer = setTimeout(function () { finish(false); }, 4000); // slow network: play now, update next time
    swRegistration.then(function (reg) { return reg && reg.update().then(function () { return reg; }); }).then(function (reg) {
      var incoming = reg && (reg.installing || reg.waiting);
      if (!incoming) { finish(false); return; }
      // An update is downloading (about 1.5 MB): allow it longer, then give up and play the current version
      clearTimeout(timer);
      setStatus('Updating…');
      setTimeout(function () { finish(false); }, 20000);
      incoming.addEventListener('statechange', function () { if (incoming.state === 'redundant') finish(false); });
    }).catch(function () { finish(false); }); // offline
  });
}

// iOS keeps home-screen apps in memory, so also look for updates when the app comes back to the front.
// A new version found here is downloaded now and used from the next launch (never mid-game).
document.addEventListener('visibilitychange', function () {
  if (!document.hidden) swRegistration.then(function (reg) { if (reg) reg.update().catch(function () {}); });
});

window.addEventListener('error', function (e) { if (!engineStarted) fail(e.message); });

(function loadEngine() {
  if (typeof WebAssembly !== 'object') { fail('This browser does not support WebAssembly.'); return; }
  var s = document.createElement('script');
  s.src = GAME.enginePath + 's1fs2a.js';
  s.onerror = function () { fail('Could not load the game engine (s1fs2a.js).'); };
  document.body.appendChild(s);
})();
