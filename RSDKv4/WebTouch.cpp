// Simplified on-screen buttons for the web port.
//
// Sonic 1 Forever and Sonic 2 Absolute draw their touch controls from their own scripts
// (Global/TouchControls.txt draws them, PlayerObject's TouchControls_Main reads them): a D-pad and a
// pad of four buttons. B and X only repeat A (jump), and Y is only used for the Super transformation
// and Time Attack restarts. Without touching the game's files, the engine here:
//  - draws one big A instead of the four-button pad, plus a small Y only when Y does something,
//  - answers the scripts' CheckTouchRect() calls for the four buttons' rectangles with the new
//    buttons' (larger) touch areas, and never for B and X.
// Everything else (D-pad, Start/Select, menus) is unchanged. In debug mode the original pad is kept,
// since it uses all four buttons.
#include "RetroEngine.hpp"
#if RETRO_PLATFORM == RETRO_WEB
#include <emscripten.h>
#endif

#if RETRO_PLATFORM == RETRO_WEB

// The pad as the scripts lay it out, relative to the right edge of the screen (x) and the top (y)
enum PadButton { PAD_NONE = -1, PAD_A, PAD_B, PAD_X, PAD_Y };

// Sprite frames in TouchControls.txt: 5 = whole pad, 6-9 = lit X, A, Y, B
#define FRAME_PAD   5
#define FRAME_LITX  6
#define FRAME_LITA  7
#define FRAME_LITY  8
#define FRAME_LITB  9

// Unlit / lit A and Y on Global/TouchControls.gif (36x36 each)
#define SPR_A_X     102
#define SPR_A_Y     73
#define SPR_A_LIT_X 211
#define SPR_A_LIT_Y 73
#define SPR_Y_X     102
#define SPR_Y_Y     1
#define SPR_Y_LIT_X 211
#define SPR_Y_LIT_Y 1

// New layout. Centres are offsets from the right edge / the top of the 240-line screen.
// The big A sits level with the D-pad's centre and mirrors its distance from the edge.
#define A_CX     58
#define A_CY     181
#define A_SCALE  0x380 // 1.75x: 63 pixels across (0x200 = 1x)
#define Y_CX     104
#define Y_CY     133
#define Y_SCALE  0x190 // about 0.8x: 28 pixels across

static int FindType(const char *name)
{
    for (int o = 0; o < OBJECT_COUNT; ++o) {
        if (typeNames[o][0] && StrComp(typeNames[o], name))
            return o;
    }
    return -1;
}

static int TypeInSlots(int type, int count)
{
    if (type < 0)
        return false;
    for (int i = 0; i < count; ++i) {
        if (objectEntityList[i].type == type)
            return true;
    }
    return false;
}

static bool SaveRAMFlag(const char *alias, bool fallback)
{
    int index = 0;
    return GetPublicAliasSaveRAMIndex(alias, &index) ? saveRAM[index] != 0 : fallback;
}

// The simplified layout is used while the game's touch controls are on screen, except in debug mode
static bool LayoutActive()
{
    if (Engine.gameDeviceType != RETRO_MOBILE)
        return false;
    if (!TypeInSlots(FindType("TouchControls"), 64))
        return false;
    int debugType = FindType("DebugMode");
    return debugType < 0 || objectEntityList[0].type != debugType;
}

// Y does something: Time Attack (restart), golf (look at the hole), or Super (transform / turn back)
static bool YNeeded()
{
    int gameMode = GetGlobalVariableByName("options.gameMode");
    if (gameMode == 2 && timeEnabled) // Time Attack, while the clock runs
        return true;
    if (gameMode == 5) // Sonic 1 Forever's golf mode
        return true;

    int superState = 0;
    if (!GetPublicStaticVariable("PlayerObject_SuperState", &superState))
        return false;
    if (superState == 1) // Super now: Y turns back, if that option is on
        return SaveRAMFlag("saved.Supercancel", false);

    Entity *player = &objectEntityList[0];
    if (GetGlobalVariableByName("specialStage.emeralds") != 127 || player->values[0] < 50) // all emeralds, 50 rings
        return false;
    if (!SaveRAMFlag("saved.superStates", true)) // Super forms turned off in the options
        return false;
    int actFinish = FindType("ActFinish");
    if (actFinish >= 0 && objectEntityList[30].type == actFinish)
        return false;
    return player->gravity == 1; // only in the air, where the transformation happens
}

static bool InCircle(int x, int y, int cx, int cy, int r) { return (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r; }

static bool TouchedY(int x, int y) { return InCircle(x, y, SCREEN_XSIZE - Y_CX, Y_CY, 24); }

static bool TouchedA(int x, int y, bool yShown)
{
    if (yShown && TouchedY(x, y))
        return false;
    // Generous: the whole lower-right area around the button
    return x > SCREEN_XSIZE - 124 && y > 120;
}

static PadButton ScriptRectButton(int x1, int y1, int x2, int y2)
{
    int w = SCREEN_XSIZE;
    if (x1 == w - 90 && y1 == 193 && x2 == w - 54 && y2 == 230)
        return PAD_A;
    if (x1 == w - 54 && y1 == 157 && x2 == w - 18 && y2 == 193)
        return PAD_B;
    if (x1 == w - 126 && y1 == 157 && x2 == w - 90 && y2 == 193)
        return PAD_X;
    if (x1 == w - 90 && y1 == 121 && x2 == w - 54 && y2 == 157)
        return PAD_Y;
    return PAD_NONE;
}

// Fixes to Sonic 2 Absolute's touch rectangles, applied as its scripts call CheckTouchRect().
void WebTouch_AdjustScriptRect(int *x1, int *y1, int *x2, int *y2)
{
    // The pause menu draws Resume/Restart/Exit in a 106-wide panel at the right edge of the screen, but
    // its touch rectangles are screen.xcenter + 120..200, which only match at 16:9 (426 wide). At other
    // widths (e.g. Full) the taps miss, so move them to the same place relative to the right edge.
    if (SCREEN_CENTERX != 213 && *x1 == SCREEN_CENTERX + 120 && *x2 == SCREEN_CENTERX + 200) {
        int pauseType = FindType("PauseMenu");
        if (pauseType > 0 && objectEntityList[objectEntityPos].type == pauseType) {
            int shift = SCREEN_CENTERX - 213;
            *x1 += shift;
            *x2 += shift;
        }
        return;
    }

    // Options (main menu): on the highlighted row, only two small areas at the right change the value,
    // xsize-128..-60 (back) and the last 48 pixels (next). Make a tap anywhere on the row step to the next
    // value, like Sonic 1 Forever: widen "next" to the whole row (x 25 on) and drop "back".
    // games.json "tapOptions" turns this on (Sonic 2 Absolute).
    static int tapOptions = -1;
    if (tapOptions < 0)
        tapOptions = EM_ASM_INT({ return Module.s1fTapOptions ? 1 : 0; });
    if (tapOptions && *y2 - *y1 == 12 && *y1 >= 53 && activeStageList == STAGELIST_PRESENTATION
        && StrComp(stageList[STAGELIST_PRESENTATION][stageListPosition].folder, "MainMenu")) {
        if (*x1 == SCREEN_XSIZE - 128 && *x2 == SCREEN_XSIZE - 60) {
            *x1 = *x2 = -1; // never matches
        }
        else if (*x1 == SCREEN_XSIZE - 48 && *x2 == SCREEN_XSIZE) {
            *x1 = 25;
        }
    }
}

bool WebTouch_CheckRect(int x1, int y1, int x2, int y2, int *result)
{
    PadButton button = ScriptRectButton(x1, y1, x2, y2);
    if (button == PAD_NONE || !LayoutActive())
        return false;

    *result = -1;
    if (button == PAD_B || button == PAD_X)
        return true;
    bool yShown = YNeeded();
    if (button == PAD_Y && !yShown)
        return true;
    for (int f = 0; f < touches; ++f) {
        if (!touchDown[f])
            continue;
        if (button == PAD_A ? TouchedA(touchX[f], touchY[f], yShown) : TouchedY(touchX[f], touchY[f]))
            *result = f;
    }
    return true;
}

// Sonic 2 Absolute's Nick Arcade "Time Over" screen (EHZ NoTitleCard.txt, the "Blank Title Card" object
// in state 9) offers Restart and Exit, but reads only the controller: the game's touch controls run in
// the player object, which is paused there, so phones were stuck on it. A tap on the left half of the
// screen picks Restart, the right half Exit.
#define NICKARCADE_MENU_STATE 9
#define NICKARCADE_HIGHLIGHT  14 // object.value14: end.highlight, 0 = Restart, 1 = Exit
void WebTouch_ProcessMenus()
{
    static bool wasTouching = false;
    bool touching = false;
    for (int f = 0; f < touches; ++f) touching |= touchDown[f] != 0;
    bool tapped = touching && !wasTouching;
    wasTouching = touching;
    if (!tapped || Engine.gameDeviceType != RETRO_MOBILE)
        return;

    int type = FindType("BlankTitleCard"); // type names are stored without spaces
    if (type < 0)
        return;
    for (int i = 0; i < ENTITY_COUNT; ++i) {
        if (objectEntityList[i].type != type || objectEntityList[i].state != NICKARCADE_MENU_STATE)
            continue;
        int x = 0;
        for (int f = 0; f < touches; ++f) {
            if (touchDown[f])
                x = touchX[f];
        }
        objectEntityList[i].values[NICKARCADE_HIGHLIGHT] = x < SCREEN_CENTERX ? 0 : 1;
        // The stage rebuilds inputPress from the buttons (CheckKeyPress), so press the A button itself.
        // setHeld() (not just .press) so the next ProcessInput() sees it held and releases it.
        inputDevice[INPUT_BUTTONA].setHeld();
        return;
    }
}

// Scaled, alpha-blended copy of a square region of a sprite sheet (nearest neighbour). The engine's
// own scaled drawing (DrawSpriteAllFX) needs sheets with power-of-two widths, which this one isn't.
static void DrawButton(Entity *entity, int cx, int cy, int scale, int sprX, int sprY, int sheetID)
{
    const int size = 36;
    int alpha      = entity->inkEffect == INK_ALPHA ? entity->alpha : 0xFF;
    if (alpha <= 0)
        return;
    if (alpha > 0xFF)
        alpha = 0xFF;
    GFXSurface *surface = &gfxSurface[sheetID];
    if (sprX + size > surface->width || sprY + size > surface->height)
        return;
    int drawSize = size * scale >> 9;
    int left     = SCREEN_XSIZE - cx - drawSize / 2;
    int top      = cy - drawSize / 2;
    for (int y = 0; y < drawSize; ++y) {
        int py = top + y;
        if (py < 0 || py >= SCREEN_YSIZE)
            continue;
        ushort *palette = fullPalette[gfxLineBuffer[py]];
        byte *row       = &graphicData[surface->dataPosition + (sprY + y * size / drawSize) * surface->width + sprX];
        ushort *dst     = &Engine.frameBuffer[py * GFX_LINESIZE];
        for (int x = 0; x < drawSize; ++x) {
            int px = left + x;
            if (px < 0 || px >= SCREEN_XSIZE)
                continue;
            byte index = row[x * size / drawSize];
            if (!index)
                continue;
            ushort color = palette[index];
            if (alpha == 0xFF) {
                dst[px] = color;
                continue;
            }
            ushort back = dst[px];
            int r = (((back >> 11) & 0x1F) * (0x100 - alpha) + ((color >> 11) & 0x1F) * alpha) >> 8;
            int g = (((back >> 5) & 0x3F) * (0x100 - alpha) + ((color >> 5) & 0x3F) * alpha) >> 8;
            int b = ((back & 0x1F) * (0x100 - alpha) + (color & 0x1F) * alpha) >> 8;
            dst[px] = (ushort)((r << 11) | (g << 5) | b);
        }
    }
}

bool WebTouch_DrawFrame(Entity *entity, int frameID, int sheetID)
{
    if (frameID < FRAME_PAD || frameID > FRAME_LITB)
        return false;
    int touchType = FindType("TouchControls");
    if (touchType < 0 || entity->type != touchType || !LayoutActive())
        return false;

    if (frameID == FRAME_PAD) { // the pad is drawn once per frame: draw the new buttons in its place
        if (inputDown.A)
            DrawButton(entity, A_CX, A_CY, A_SCALE, SPR_A_LIT_X, SPR_A_LIT_Y, sheetID);
        else
            DrawButton(entity, A_CX, A_CY, A_SCALE, SPR_A_X, SPR_A_Y, sheetID);
        if (YNeeded()) {
            if (inputDown.Y)
                DrawButton(entity, Y_CX, Y_CY, Y_SCALE, SPR_Y_LIT_X, SPR_Y_LIT_Y, sheetID);
            else
                DrawButton(entity, Y_CX, Y_CY, Y_SCALE, SPR_Y_X, SPR_Y_Y, sheetID);
        }
    }
    return true; // the script's own pad and lit buttons are not drawn
}

#endif
