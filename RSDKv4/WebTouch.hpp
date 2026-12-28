#ifndef WEBTOUCH_H
#define WEBTOUCH_H

// Simplified touch buttons for the web port (see WebTouch.cpp). Team Forever's scripts draw and read a
// four-button pad (A, B, X, Y); on the web it becomes one big A, plus a small Y shown only when needed.

bool GetPublicStaticVariable(const char *name, int *value);
bool GetPublicAliasSaveRAMIndex(const char *name, int *index);

#if RETRO_PLATFORM == RETRO_WEB
// FUNC_CHECKTOUCHRECT: returns true and sets *result if this rect is one of the pad's buttons
bool WebTouch_CheckRect(int x1, int y1, int x2, int y2, int *result);
void WebTouch_AdjustScriptRect(int *x1, int *y1, int *x2, int *y2);
// FUNC_DRAWSPRITESCREENFX: returns true if the engine drew (or hid) this frame instead of the script
bool WebTouch_DrawFrame(Entity *entity, int frameID, int sheetID);
// After ProcessInput(): turns taps into presses on screens the game's touch controls don't reach
void WebTouch_ProcessMenus();
#endif

#endif
