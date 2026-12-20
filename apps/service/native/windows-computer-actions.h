#pragma once
#include <windows.h>
#include <string>

enum class ActionDelivery { Blocked, Unknown, Sent };

// This handler receives an already authorized, image-bound top-level HWND.
// Only send messages to that window or its own same-process client controls.
// No synthetic modifier state, cursor mutation, activation or foreground APIs.
static ActionDelivery windowAction(HWND window, POINT clientPoint,
                                   const std::wstring& method,
                                   const std::wstring& keyOrDirection,
                                   int amount) {
  using Result = ActionDelivery;
  DWORD pid = 0;
  DWORD thread = GetWindowThreadProcessId(window, &pid);
  HWND foreground = GetForegroundWindow();
  if (!thread || !pid || !foreground || IsIconic(window) ||
      !IsWindowVisible(window) || !IsWindowEnabled(window)) return Result::Blocked;

  auto owned = [&](HWND target) {
    DWORD current = 0;
    return target && GetWindowThreadProcessId(target, &current) && current == pid &&
           GetAncestor(target, GA_ROOT) == window && IsWindowVisible(target) &&
           IsWindowEnabled(target) && GetForegroundWindow() == foreground;
  };
  auto send = [&](HWND target, UINT msg, WPARAM wp, LPARAM lp) {
    DWORD_PTR ignored;
    return owned(target) &&
           SendMessageTimeoutW(target, msg, wp, lp, SMTO_ABORTIFHUNG | SMTO_BLOCK |
                               SMTO_ERRORONEXIT, 750, &ignored) &&
           GetForegroundWindow() == foreground;
  };
  if (method == L"press") {
    // A request cannot activate a window or choose a different input target.
    if (foreground != window) return Result::Blocked;
    GUITHREADINFO gui{sizeof(gui)};
    if (!GetGUIThreadInfo(thread, &gui) || !owned(gui.hwndFocus) ||
        gui.hwndCapture || gui.hwndMenuOwner || gui.hwndMoveSize) return Result::Blocked;
    HWND target = gui.hwndFocus;
    if (keyOrDirection == L"Ctrl+A") {
      wchar_t cls[64]{};
      if (!GetClassNameW(target, cls, 64) || _wcsicmp(cls, L"Edit") ||
          (GetWindowLongPtrW(target, GWL_STYLE) & ES_PASSWORD)) return Result::Blocked;
      return send(target, EM_SETSEL, 0, -1) ? Result::Sent : Result::Unknown;
    }
    UINT key = keyOrDirection == L"ArrowUp" ? VK_UP :
               keyOrDirection == L"ArrowDown" ? VK_DOWN :
               keyOrDirection == L"ArrowLeft" ? VK_LEFT :
               keyOrDirection == L"ArrowRight" ? VK_RIGHT :
               keyOrDirection == L"Home" ? VK_HOME :
               keyOrDirection == L"End" ? VK_END :
               keyOrDirection == L"PageUp" ? VK_PRIOR :
               keyOrDirection == L"PageDown" ? VK_NEXT : 0;
    if (!key) return Result::Blocked;
    // Respect the user's actual modifier state, never combine with a held key.
    for (int modifier : {VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN})
      if (GetAsyncKeyState(modifier) & 0x8000) return Result::Blocked;
    const LPARAM bits = 1 | (MapVirtualKeyW(key, MAPVK_VK_TO_VSC) << 16) | (1 << 24);
    if (!send(target, WM_KEYDOWN, key, bits)) return Result::Unknown;
    return send(target, WM_KEYUP, key, bits | 0xc0000000u) ? Result::Sent : Result::Unknown;
  }

  if (method != L"doubleClick" && method != L"rightClick" && method != L"scroll")
    return Result::Blocked;
  RECT client{};
  if (!GetClientRect(window, &client) || !PtInRect(&client, clientPoint)) return Result::Blocked;
  POINT screen = clientPoint;
  if (!ClientToScreen(window, &screen)) return Result::Blocked;
  HWND target = window;
  POINT point = clientPoint;
  for (int depth = 0; depth < 32; ++depth) {
    HWND child = ChildWindowFromPointEx(target, point, CWP_SKIPINVISIBLE | CWP_SKIPTRANSPARENT);
    if (!child || !owned(child)) return Result::Blocked;
    if (child == target) break;
    if (depth == 31) return Result::Blocked;
    target = child;
    point = screen;
    if (!ScreenToClient(target, &point) || !GetClientRect(target, &client) ||
        !PtInRect(&client, point)) return Result::Blocked;
  }
  auto fits = [](POINT p) {
    return p.x >= -32768 && p.x <= 32767 && p.y >= -32768 && p.y <= 32767;
  };
  if (!fits(screen) || !fits(point)) return Result::Blocked;
  if (method == L"scroll") {
    if (amount < 1 || amount > 2000) return Result::Blocked;
    const bool horizontal = keyOrDirection == L"left" || keyOrDirection == L"right";
    if (!horizontal && keyOrDirection != L"up" && keyOrDirection != L"down")
      return Result::Blocked;
    const int sign = keyOrDirection == L"down" || keyOrDirection == L"left" ? -1 : 1;
    // One wheel detent per 120 requested pixels; the owning control determines
    // actual movement. The caller must observe the resulting window.
    const int delta = sign * ((amount + 119) / 120) * WHEEL_DELTA;
    return send(target, horizontal ? WM_MOUSEHWHEEL : WM_MOUSEWHEEL,
                MAKEWPARAM(0, delta), MAKELPARAM(screen.x, screen.y))
           ? Result::Sent : Result::Unknown;
  }
  if (method == L"rightClick") {
    return send(target, WM_CONTEXTMENU, reinterpret_cast<WPARAM>(target),
                MAKELPARAM(screen.x, screen.y)) ? Result::Sent : Result::Unknown;
  }
  // A single native double-click notification avoids emulating a pair of
  // independent clicks or leaving an outstanding button-down.
  if (!(GetClassLongPtrW(target, GCL_STYLE) & CS_DBLCLKS)) return Result::Blocked;
  const LPARAM pos = MAKELPARAM(point.x, point.y);
  if (!send(target, WM_LBUTTONDBLCLK, MK_LBUTTON, pos)) return Result::Unknown;
  return send(target, WM_LBUTTONUP, 0, pos) ? Result::Sent : Result::Unknown;
}
