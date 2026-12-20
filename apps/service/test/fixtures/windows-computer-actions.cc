#include "../../native/windows-computer-actions.h"
#include <cassert>

static int scrolls, doubles, menus, keyEvents, ups;
static LRESULT CALLBACK Receiver(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  switch (msg) {
    case WM_MOUSEWHEEL: assert(GET_WHEEL_DELTA_WPARAM(wp) == -600); ++scrolls; return 0;
    case WM_MOUSEHWHEEL: assert(GET_WHEEL_DELTA_WPARAM(wp) == 120); ++scrolls; return 0;
    case WM_LBUTTONDBLCLK: ++doubles; return 0;
    case WM_LBUTTONUP: ++ups; return 0;
    case WM_CONTEXTMENU: ++menus; return 0;
    case WM_KEYDOWN: case WM_KEYUP: ++keyEvents; return 0;
    default: return DefWindowProcW(hwnd,msg,wp,lp);
  }
}

int main() {
  WNDCLASSW cls{};
  cls.style=CS_DBLCLKS;
  cls.hInstance=GetModuleHandle(nullptr);
  cls.lpfnWndProc=Receiver;
  cls.lpszClassName=L"KiteWindowActionFixture";
  assert(RegisterClassW(&cls));
  HWND previous=GetForegroundWindow();
  POINT before{};
  assert(GetCursorPos(&before));
  HWND window=CreateWindowExW(WS_EX_NOACTIVATE|WS_EX_TOOLWINDOW,cls.lpszClassName,
    L"Kite native test",WS_POPUP,0,0,40,40,nullptr,nullptr,cls.hInstance,nullptr);
  assert(window);
  ShowWindow(window,SW_SHOWNOACTIVATE);
  using R=ActionDelivery;
  POINT p{10,10};
  assert(windowAction(window,p,L"press",L"Alt+F4",0)==R::Blocked);
  assert(windowAction(window,p,L"press",L"ArrowDown",0)==R::Blocked);
  assert(windowAction(window,p,L"scroll",L"down",2001)==R::Blocked);
  assert(windowAction(window,p,L"scroll",L"back",600)==R::Blocked);
  assert(windowAction(window,{-1,5},L"rightClick",L"",0)==R::Blocked);
  assert(windowAction(window,p,L"scroll",L"down",600)==R::Sent);
  assert(windowAction(window,p,L"scroll",L"right",100)==R::Sent);
  assert(windowAction(window,p,L"doubleClick",L"",0)==R::Sent);
  assert(windowAction(window,p,L"rightClick",L"",0)==R::Sent);
  assert(scrolls==2 && doubles==1 && menus==1 && keyEvents==0 && ups==1);
  DestroyWindow(window);
  assert(windowAction(window,p,L"rightClick",L"",0)==R::Blocked);
  POINT after{};
  assert(GetCursorPos(&after) && before.x==after.x && before.y==after.y);
  assert(previous==GetForegroundWindow());
}
