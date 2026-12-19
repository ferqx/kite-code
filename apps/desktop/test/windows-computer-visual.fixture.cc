#include <windows.h>
#include <cstdio>

static LRESULT CALLBACK receiver(HWND window, UINT message, WPARAM wp, LPARAM lp) {
  if (message == WM_PRINTCLIENT || message == WM_PAINT) {
    PAINTSTRUCT paint{};
    HDC dc = message == WM_PAINT ? BeginPaint(window, &paint) : HDC(wp);
    RECT bounds{0, 0, 200, 130};
    FillRect(dc, &bounds, (HBRUSH)GetStockObject(WHITE_BRUSH));
    TextOutW(dc, 15, 64, L"Testing", 7);
    if (message == WM_PAINT) EndPaint(window, &paint);
    return 0;
  }
  switch (message) {
    case WM_LBUTTONUP:
    case WM_CONTEXTMENU:
    case WM_MOUSEWHEEL:
    case WM_MOUSEMOVE:
    case WM_LBUTTONDBLCLK:
      printf("msg %u\n", message);
      fflush(stdout);
      return 0;
    case WM_TIMER:
      PostQuitMessage(0);
      return 0;
    default:
      return DefWindowProcW(window, message, wp, lp);
  }
}

int main() {
  if (!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)) return 1;
  WNDCLASSW cls{};
  cls.style = CS_DBLCLKS;
  cls.lpfnWndProc = receiver;
  cls.lpszClassName = L"KiteSpecificVisualFixture";
  cls.hInstance = GetModuleHandle(nullptr);
  if (!RegisterClassW(&cls)) return 1;
  HWND window = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, cls.lpszClassName,
    L"Visual Fixture", WS_POPUP, 50, 50, 200, 130, nullptr, nullptr, cls.hInstance, nullptr);
  if (!window || !SetTimer(window, 1, 20000, nullptr)) return 1;
  ShowWindow(window, SW_SHOWNOACTIVATE);
  UpdateWindow(window);
  FILETIME birth{}, exit{}, kernel{}, user{};
  if (!GetProcessTimes(GetCurrentProcess(), &birth, &exit, &kernel, &user)) return 1;
  ULONGLONG ticks = (ULONGLONG(birth.dwHighDateTime) << 32) | birth.dwLowDateTime;
  printf("%llu %lu windows-proc-v1:%llu:%llu\n", (ULONGLONG)window,
         GetCurrentProcessId(), ticks / 10000000, ticks % 10000000);
  fflush(stdout);
  MSG message;
  while (GetMessageW(&message, nullptr, 0, 0) > 0) DispatchMessageW(&message);
}
