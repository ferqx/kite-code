#include <windows.h>
#include <cstdio>

static HWND initialForeground;
static POINT initialCursor;
static DWORD initialClipboard;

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
    case WM_COMMAND:
      if (LOWORD(wp)==42 && HIWORD(wp)==BN_DOUBLECLICKED) {
        printf("button double\n");
        fflush(stdout);
      }
      return 0;
    case WM_CONTEXTMENU:
      if (HWND(wp)==GetDlgItem(window,42)) {
        printf("button context\n");
        fflush(stdout);
        return 0;
      }
      printf("msg %u at %llu\n",message,GetTickCount64());
      fflush(stdout);
      return 0;
    case WM_MOUSEHWHEEL:
    case WM_MOUSEWHEEL:
      printf("msg %u delta %d flags %u\n",message,GET_WHEEL_DELTA_WPARAM(wp),LOWORD(wp));
      fflush(stdout);
      return 0;
    case WM_LBUTTONDOWN:
    case WM_LBUTTONUP:
    case WM_MOUSEMOVE:
    case WM_LBUTTONDBLCLK:
      printf("msg %u at %llu\n", message,GetTickCount64());
      fflush(stdout);
      return 0;
    case WM_TIMER:
      if (wp==2) {
        POINT cursor{};
        if (GetForegroundWindow()==initialForeground && GetCursorPos(&cursor) &&
            cursor.x==initialCursor.x && cursor.y==initialCursor.y &&
            GetClipboardSequenceNumber()==initialClipboard) return 0;
        printf("interference\n");
        fflush(stdout);
      }
      PostQuitMessage(0);
      return 0;
    default:
      return DefWindowProcW(window, message, wp, lp);
  }
}

int main() {
  if (!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)) return 1;
  initialForeground=GetForegroundWindow();
  initialClipboard=GetClipboardSequenceNumber();
  if (!initialForeground || !GetCursorPos(&initialCursor)) return 1;
  WNDCLASSW cls{};
  cls.style = CS_DBLCLKS;
  cls.lpfnWndProc = receiver;
  cls.lpszClassName = L"KiteSpecificVisualFixture";
  cls.hInstance = GetModuleHandle(nullptr);
  if (!RegisterClassW(&cls)) return 1;
  HWND window = CreateWindowExW(WS_EX_NOACTIVATE, cls.lpszClassName,
    L"Visual Fixture", WS_POPUP, 50, 50, 200, 130, nullptr, nullptr, cls.hInstance, nullptr);
  if (!window || !SetTimer(window, 1, 30000, nullptr) || !SetTimer(window, 2, 20, nullptr)) return 1;
  auto button=CreateWindowExW(0,L"Button",L"Probe",WS_CHILD|WS_VISIBLE|BS_NOTIFY,
    110,55,75,26,window,HMENU(42),cls.hInstance,nullptr);
  if (!button) return 1;
  ShowWindow(window, SW_SHOWNOACTIVATE);
  UpdateWindow(window);
  FILETIME birth{}, exit{}, kernel{}, user{};
  if (!GetProcessTimes(GetCurrentProcess(), &birth, &exit, &kernel, &user)) return 1;
  ULONGLONG ticks = (ULONGLONG(birth.dwHighDateTime) << 32) | birth.dwLowDateTime;
  RECT box{};
  if (!GetWindowRect(button,&box)) return 1;
  printf("%llu %lu windows-proc-v1:%llu:%llu %ld %ld %ld %ld\n", (ULONGLONG)window,
         GetCurrentProcessId(), ticks / 10000000, ticks % 10000000,
         box.left,box.top,box.right-box.left,box.bottom-box.top);
  fflush(stdout);
  MSG message;
  while (GetMessageW(&message, nullptr, 0, 0) > 0) DispatchMessageW(&message);
}
