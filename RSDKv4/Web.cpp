// Web (Emscripten / WebAssembly) platform glue.
// The launcher page (web/index.html) mounts persistent storage at BASE_PATH, puts the
// user's Data.rsdk there, then calls main(). Everything below assumes that has happened.
#include "RetroEngine.hpp"

#if RETRO_PLATFORM == RETRO_WEB
#include <emscripten.h>

// Touch UI (virtual D-pad, tap menus) on phones/tablets, keyboard/controller UI elsewhere.
// The launcher can force either one by setting Module.s1fDeviceType to "mobile" or "standard".
EM_JS(int, web_wants_touch_ui, (), {
    if (typeof window === 'undefined') return 0; // node (scriptcheck tool)
    var forced = (typeof Module !== 'undefined' && Module.s1fDeviceType) || "";
    if (forced === 'mobile') return 1;
    if (forced === 'standard') return 0;
    return (('ontouchstart' in window) || navigator.maxTouchPoints > 0) ? 1 : 0;
});

int Web_GetGamePlatform() { return web_wants_touch_ui() ? RETRO_MOBILE : RETRO_STANDARD; }

// Ask the launcher to flush the in-memory filesystem to IndexedDB (saves, settings, mod config).
void Web_RequestSync()
{
    EM_ASM({
        if (Module.s1fRequestSync)
            Module.s1fRequestSync();
    });
}

static double lastFrameTime = 0.0;
static int onModScreen      = -1;

// Lets the page show its "Mods & files" button on the game's own mod list: Sonic 1 Forever's main
// menu (the presentation stage in the "MainMenu" folder) puts a "Mod Menu" object in a slot while it's
// open; Sonic 2 Absolute's Mods entry opens the engine's built-in mod list.
static void Web_CheckModScreen()
{
    int now = 0;
    if (Engine.gameMode == ENGINE_MAINGAME && activeStageList == STAGELIST_PRESENTATION
        && StrComp(stageList[STAGELIST_PRESENTATION][stageListPosition].folder, "MainMenu")) {
        int modMenuType = -1;
        for (int o = 0; o < OBJECT_COUNT; ++o) {
            if (typeNames[o][0] && StrComp(typeNames[o], "ModMenu")) {
                modMenuType = o;
                break;
            }
        }
        for (int i = 0; modMenuType > 0 && i < 64 && !now; ++i) now = objectEntityList[i].type == modMenuType;
    }
#if RETRO_USE_MOD_LOADER
    // Sonic 2 Absolute's Mods entry opens the engine's built-in mod list (OpenModMenu)
    if (Engine.gameMode == ENGINE_DEVMENU && stageMode == DEVMENU_MODMENU)
        now = 2;
#endif
    if (now != onModScreen) {
        onModScreen = now;
        EM_ASM({
            if (Module.s1fOnModScreen)
                Module.s1fOnModScreen($0);
        }, now);
    }
}
// The page's Back button on Sonic 2 Absolute's built-in mod list: phones have no B key there, so the
// button sets Module.s1fModMenuBack and the mod list (Debug.cpp) leaves as if B was pressed.
bool Web_TakeModMenuBack()
{
    return EM_ASM_INT({
        var b = Module.s1fModMenuBack;
        Module.s1fModMenuBack = 0;
        return b ? 1 : 0;
    });
}

static double frameAccum    = 0.0;

// Called once per requestAnimationFrame. The game logic is locked to Engine.refreshRate (60Hz),
// so 120Hz ProMotion screens run a frame every other callback and slow devices catch up by at most
// one extra frame instead of spiralling.
static void Web_MainLoopIter()
{
    double now       = emscripten_get_now();
    double frameTime = 1000.0 / (Engine.refreshRate > 0 ? Engine.refreshRate : 60);

    if (lastFrameTime == 0.0)
        lastFrameTime = now - frameTime;

    double delta  = now - lastFrameTime;
    lastFrameTime = now;
    if (delta > 250.0) // tab was hidden or the device slept: don't fast-forward
        delta = frameTime;

    frameAccum += delta;

    // 2ms of slack keeps 60Hz displays at exactly one update per callback despite timer jitter
    int steps = 0;
    while (frameAccum >= frameTime - 2.0 && steps < 2) {
        Engine.RunFrame();
        Web_CheckModScreen();
        frameAccum -= frameTime;
        ++steps;

        if (!Engine.running) {
            emscripten_cancel_main_loop();
            Engine.Shutdown();
            Web_RequestSync();
            EM_ASM({
                if (Module.s1fOnExit)
                    Module.s1fOnExit();
            });
            return;
        }
    }

    if (frameAccum < -frameTime)
        frameAccum = 0.0;
}

void Web_RunMainLoop()
{
    // Init() leaves running == false when the data files couldn't be loaded. Natively the while-loop
    // just never runs; here RunFrame() would set it back to true, so stop before the loop starts.
    if (!Engine.running) {
        Engine.Shutdown();
        EM_ASM({
            if (Module.s1fOnStartFailed)
                Module.s1fOnStartFailed();
        });
        return;
    }

    // The launcher names a file only the right official app has (Module.s1fDataCheckFile, e.g. Emerald
    // Hill's music for Sonic 2 Absolute). Team Forever's files include every stage, so data from the other
    // game's app still runs, just without most music; tell the page so it can say why.
    char checkFile[0x100];
    EM_ASM({
        var f = Module.s1fDataCheckFile || '';
        stringToUTF8(f, $0, $1);
    }, checkFile, (int)sizeof(checkFile));
    if (checkFile[0]) {
        FileInfo info;
        if (LoadFile(checkFile, &info))
            CloseFile();
        else
            EM_ASM({
                if (Module.s1fOnWrongData)
                    Module.s1fOnWrongData();
            });
    }

    // fps = 0 -> use requestAnimationFrame; simulate_infinite_loop = 1 -> Run() never returns,
    // which keeps main()'s stack (and Engine) alive the way the native while-loop does.
    emscripten_set_main_loop(Web_MainLoopIter, 0, 1);
}

#endif
