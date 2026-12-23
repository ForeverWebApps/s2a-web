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
static int onMainMenu       = -1;

// Lets the page show its "Mods & files" button while the main menu is up (both games' main menu is
// the presentation stage in the "MainMenu" folder)
static void Web_CheckMainMenu()
{
    int now = Engine.gameMode == ENGINE_MAINGAME && activeStageList == STAGELIST_PRESENTATION
              && StrComp(stageList[STAGELIST_PRESENTATION][stageListPosition].folder, "MainMenu");
    if (now != onMainMenu) {
        onMainMenu = now;
        EM_ASM({
            if (Module.s1fOnMainMenu)
                Module.s1fOnMainMenu($0);
        }, now);
    }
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
        Web_CheckMainMenu();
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

    // fps = 0 -> use requestAnimationFrame; simulate_infinite_loop = 1 -> Run() never returns,
    // which keeps main()'s stack (and Engine) alive the way the native while-loop does.
    emscripten_set_main_loop(Web_MainLoopIter, 0, 1);
}

#endif
