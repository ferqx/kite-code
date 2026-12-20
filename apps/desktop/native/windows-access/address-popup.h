// One owned, non-activating Win32 list. Keyboard input, including the IME,
// stays with the Root address field. Never attach a hook to the page HWND.
#include <commctrl.h>
#pragma comment(lib, "comctl32.lib")
#pragma comment(lib, "gdi32.lib")

namespace address_popup {
static thread_local HWND visible = nullptr;

// The JS callback belongs to exactly one set of rows. Dispatch outside the
// window procedure so a selection cannot synchronously re-enter Chromium.
static void deliver(napi_env env, napi_value callback, void*, void* data) {
  if (!env || !callback) return;
  napi_value receiver, index;
  if (p_napi_get_undefined(env, &receiver) == napi_ok &&
      p_napi_create_int32(env, static_cast<int32_t>(reinterpret_cast<intptr_t>(data)), &index) == napi_ok)
    p_napi_call_function(env, receiver, callback, 1, &index, nullptr);
}

struct Popup {
  HWND window = nullptr, list = nullptr;
  HFONT font = nullptr, icons = nullptr;
  HBRUSH surface = nullptr, highlight = nullptr;
  COLORREF text{}, muted{}, selectedText{};
  UINT dpi = 96;
  int active = -1, pressed = -1, hot = -1;
  std::vector<std::wstring> entries;
  napi_threadsafe_function pick = nullptr;

  ~Popup() {
    if (pick) p_napi_release_threadsafe_function(pick, napi_tsfn_release);
    if (font) DeleteObject(font);
    if (icons) DeleteObject(icons);
    if (surface) DeleteObject(surface);
    if (highlight) DeleteObject(highlight);
  }
  int px(int value) const { return MulDiv(value, static_cast<int>(dpi), 96); }
  int rowHeight() const { return px(34); }

  void appearance(bool dark) {
    HIGHCONTRASTW contrast{sizeof(contrast), 0, nullptr};
    const bool high = SystemParametersInfoW(SPI_GETHIGHCONTRAST, sizeof(contrast), &contrast, 0) &&
                      (contrast.dwFlags & HCF_HIGHCONTRASTON);
    const COLORREF background = high ? GetSysColor(COLOR_WINDOW)
        : dark ? RGB(39,39,39) : RGB(250,250,250);
    const COLORREF hover = high ? GetSysColor(COLOR_HIGHLIGHT)
        : dark ? RGB(56,56,56) : RGB(234,234,234);
    text = high ? GetSysColor(COLOR_WINDOWTEXT) : dark ? RGB(237,237,237) : RGB(32,32,32);
    muted = high ? text : dark ? RGB(185,185,185) : RGB(96,96,96);
    selectedText = high ? GetSysColor(COLOR_HIGHLIGHTTEXT) : text;
    surface = CreateSolidBrush(background);
    highlight = CreateSolidBrush(hover);
    NONCLIENTMETRICSW metrics{sizeof(metrics)};
    need(SystemParametersInfoForDpi(SPI_GETNONCLIENTMETRICS, sizeof(metrics), &metrics, 0, dpi));
    font = CreateFontIndirectW(&metrics.lfMenuFont);
    LOGFONTW symbol{};
    symbol.lfHeight = -px(14);
    wcscpy_s(symbol.lfFaceName, L"Segoe MDL2 Assets");
    icons = CreateFontIndirectW(&symbol);
    need(surface && highlight && font && icons);
    const BOOL immersive = dark;
    const DWORD round = 2;
    // Windows 11 DWM attributes. Previous Windows versions ignore them.
    DwmSetWindowAttribute(window, 20, &immersive, sizeof(immersive));
    DwmSetWindowAttribute(window, 33, &round, sizeof(round));
  }

  void draw(const DRAWITEMSTRUCT& item) const {
    if (item.itemID >= entries.size()) return;
    HDC dc = item.hDC;
    const int saved = SaveDC(dc);
    RECT rect = item.rcItem;
    FillRect(dc, &rect, surface);
    const bool selected = static_cast<int>(item.itemID) == (hot < 0 ? active : hot);
    if (selected) {
      SelectObject(dc, highlight);
      SelectObject(dc, GetStockObject(NULL_PEN));
      RoundRect(dc, rect.left, rect.top + px(1), rect.right, rect.bottom - px(1), px(10), px(10));
    }
    SetBkMode(dc, TRANSPARENT);
    SelectObject(dc, icons);
    SetTextColor(dc, selected ? selectedText : muted);
    rect.left += px(11);
    constexpr auto flags = DT_NOPREFIX | DT_SINGLELINE | DT_VCENTER;
    DrawTextW(dc, L"\xe81c", 1, &rect, flags);
    SelectObject(dc, font);
    SetTextColor(dc, selected ? selectedText : text);
    rect.left += px(26);
    rect.right -= px(12);
    DrawTextW(dc, entries[item.itemID].c_str(), -1, &rect, flags | DT_END_ELLIPSIS);
    RestoreDC(dc, saved);
  }

  int hit(LPARAM point) const {
    const auto item = SendMessageW(list, LB_ITEMFROMPOINT, 0, point);
    return HIWORD(item) || LOWORD(item) >= entries.size() ? -1 : LOWORD(item);
  }

  static LRESULT CALLBACK mouse(HWND list, UINT message, WPARAM key, LPARAM point,
                                UINT_PTR, DWORD_PTR data) {
    auto& self = *reinterpret_cast<Popup*>(data);
    switch (message) {
      case WM_MOUSEACTIVATE: return MA_NOACTIVATE;
      case WM_MOUSEMOVE: {
        const int index = self.hit(point);
        if (self.hot != index) {
          self.hot = index;
          TRACKMOUSEEVENT track{sizeof(track), TME_LEAVE, list, 0};
          TrackMouseEvent(&track);
          InvalidateRect(list, nullptr, FALSE);
        }
        return 0;
      }
      case WM_MOUSELEAVE:
        self.hot = -1;
        InvalidateRect(list, nullptr, FALSE);
        return 0;
      case WM_LBUTTONDOWN:
      case WM_LBUTTONDBLCLK:
        self.pressed = self.hit(point);
        SetCapture(list);
        return 0;
      case WM_LBUTTONUP: {
        const int pressed = self.pressed;
        self.pressed = -1;
        if (GetCapture() == list) ReleaseCapture();
        if (pressed >= 0 && pressed == self.hit(point) && self.pick)
          p_napi_call_threadsafe_function(self.pick, reinterpret_cast<void*>(static_cast<intptr_t>(pressed)), napi_tsfn_nonblocking);
        return 0;
      }
      case WM_CAPTURECHANGED: self.pressed = -1; break;
    }
    return DefSubclassProc(list, message, key, point);
  }

  static Popup* get(HWND window) {
    return reinterpret_cast<Popup*>(GetWindowLongPtrW(window, GWLP_USERDATA));
  }
  static LRESULT CALLBACK procedure(HWND window, UINT message, WPARAM key, LPARAM data) {
    auto* self = get(window);
    if (self) switch (message) {
      case WM_MOUSEACTIVATE: return MA_NOACTIVATE;
      case WM_ERASEBKGND: {
        RECT r{};
        GetClientRect(window, &r);
        FillRect(reinterpret_cast<HDC>(key), &r, self->surface);
        return 1;
      }
      case WM_CTLCOLORLISTBOX: return reinterpret_cast<LRESULT>(self->surface);
      case WM_MEASUREITEM:
        reinterpret_cast<MEASUREITEMSTRUCT*>(data)->itemHeight = self->rowHeight();
        return TRUE;
      case WM_DRAWITEM:
        self->draw(*reinterpret_cast<DRAWITEMSTRUCT*>(data));
        return TRUE;
      case WM_NCDESTROY:
        SetWindowLongPtrW(window, GWLP_USERDATA, 0);
        if (visible == window) visible = nullptr;
        delete self;
        break;
    }
    return DefWindowProcW(window, message, key, data);
  }
  bool dark = false;
  static HWND create(HWND owner, UINT dpi, bool dark) {
    static const ATOM atom = [] {
      WNDCLASSW wc{};
      wc.style = CS_DROPSHADOW;
      wc.lpfnWndProc = procedure;
      wc.hInstance = GetModuleHandleW(nullptr);
      wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
      wc.lpszClassName = L"KiteAddressSuggestions";
      return RegisterClassW(&wc);
    }();
    need(atom != 0);
    auto self = std::make_unique<Popup>();
    self->dpi = dpi;
    self->dark = dark;
    HWND window = CreateWindowExW(WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, MAKEINTATOM(atom),
        L"", WS_POPUP | WS_CLIPCHILDREN, 0, 0, 0, 0, owner, nullptr, GetModuleHandleW(nullptr), nullptr);
    need(window != nullptr);
    self->window = visible = window;
    auto* popup = self.release();
    SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(popup));
    popup->appearance(dark);
    popup->list = CreateWindowExW(0, L"LISTBOX", L"\u641c\u7d22\u6216\u8f93\u5165\u7f51\u5740",
        WS_CHILD | WS_VISIBLE | LBS_HASSTRINGS | LBS_NOINTEGRALHEIGHT | LBS_OWNERDRAWFIXED,
        0, 0, 0, 0, window, nullptr, GetModuleHandleW(nullptr), nullptr);
    need(popup->list && SetWindowSubclass(popup->list, mouse, 1, reinterpret_cast<DWORD_PTR>(popup)));
    SendMessageW(popup->list, WM_SETFONT, reinterpret_cast<WPARAM>(popup->font), FALSE);
    SendMessageW(popup->list, LB_SETITEMHEIGHT, 0, popup->rowHeight());
    return window;
  }

  void present(HWND owner, const RECT& anchor, std::vector<std::wstring> values, int selected) {
    POINT origin{};
    RECT client{};
    need(ClientToScreen(owner, &origin) && GetClientRect(owner, &client));
    const int pad = px(4), gap = px(5);
    const int height = 2 * pad + rowHeight() * static_cast<int>(values.size());
    // As with a system combo box, use the monitor's work area when the
    // parent is short. Never cover the text being edited to fit the list.
    const RECT field{origin.x + px(anchor.left), origin.y + px(anchor.top),
                     origin.x + px(anchor.right), origin.y + px(anchor.bottom)};
    MONITORINFO monitor{sizeof(monitor)};
    need(GetMonitorInfoW(MonitorFromRect(&field, MONITOR_DEFAULTTONEAREST), &monitor));
    const RECT& work = monitor.rcWork;
    const int width = std::min<int>({client.right, work.right - work.left,
                                    std::max(px(180), px(anchor.right - anchor.left))});
    need(width > px(80));
    const int left = std::clamp<int>(field.left, work.left, work.right - width);
    int top = field.bottom + gap;
    if (top + height > work.bottom) top = field.top - height - gap;
    need(top >= work.top && top + height <= work.bottom);
    active = selected;
    pressed = hot = -1;
    if (entries != values) {
      entries = std::move(values);
      SendMessageW(list, WM_SETREDRAW, FALSE, 0);
      SendMessageW(list, LB_RESETCONTENT, 0, 0);
      for (const auto& value : entries)
        need(SendMessageW(list, LB_ADDSTRING, 0, reinterpret_cast<LPARAM>(value.c_str())) >= 0);
      SendMessageW(list, WM_SETREDRAW, TRUE, 0);
    }
    SendMessageW(list, LB_SETCURSEL, selected, 0);
    RECT current{};
    if (!GetWindowRect(window, &current) || current.left != left || current.top != top ||
        current.right != left + width || current.bottom != top + height) {
      need(SetWindowPos(list, nullptr, pad, pad, width - 2 * pad, height - 2 * pad, SWP_NOZORDER | SWP_NOACTIVATE));
      need(SetWindowPos(window, HWND_TOP, left, top, width, height,
          SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOOWNERZORDER));
      InvalidateRect(window, nullptr, TRUE);
    }
    InvalidateRect(list, nullptr, FALSE);
  }
};

static int integer(napi_env env, napi_value object, const char* name, int low, int high) {
  double n;
  check(p_napi_get_value_double(env, property(env, object, name), &n));
  need(n >= low && n <= high && std::floor(n) == n);
  return static_cast<int>(n);
}

// The only handle is the caller's own top-level Root. A single argument
// dismisses its list. Other roots cannot dismiss it with a delayed close.
static napi_value update(napi_env env, napi_callback_info info) {
  HWND owner = nullptr;
  bool success = false;
  try {
    napi_value args[4];
    size_t argc = 4, bytes = 0;
    void* data = nullptr;
    bool buffer = false;
    check(p_napi_get_cb_info(env, info, &argc, args, nullptr, nullptr));
    need(argc == 1 || argc == 3);
    check(p_napi_is_buffer(env, args[0], &buffer));
    need(buffer);
    check(p_napi_get_buffer_info(env, args[0], &data, &bytes));
    need(bytes == sizeof(HWND));
    std::memcpy(&owner, data, sizeof(owner));
    DWORD process = 0;
    need(GetWindowThreadProcessId(owner, &process) == GetCurrentThreadId() &&
        process == GetCurrentProcessId() && GetAncestor(owner, GA_ROOT) == owner);
    if (argc == 1) {
      if (visible && GetWindow(visible, GW_OWNER) == owner) need(DestroyWindow(visible));
    } else {
      need(GetForegroundWindow() == owner && IsWindowVisible(owner) && !IsIconic(owner));
      auto options = args[1];
      keys(env, options, {L"x", L"y", L"width", L"height", L"entries", L"active", L"dark"});
      int x = integer(env, options, "x", 0, 65536), y = integer(env, options, "y", 0, 65536);
      RECT anchor{x, y, x + integer(env, options, "width", 1, 65536),
                 y + integer(env, options, "height", 1, 65536)};
      auto rows = property(env, options, "entries");
      const auto count = arrayLength(env, rows);
      need(count > 0 && count <= 6);
      const int selected = integer(env, options, "active", -1, static_cast<int>(count) - 1);
      std::vector<std::wstring> entries;
      for (uint32_t i = 0; i < count; i++) {
        auto text = argument(env, element(env, rows, i));
        need(text.size() <= 2048 && text.find(L'\0') == std::wstring::npos);
        entries.push_back(std::move(text));
      }
      bool dark = false;
      check(p_napi_get_value_bool(env, property(env, options, "dark"), &dark));
      const UINT dpi = GetDpiForWindow(owner);
      need(dpi > 0);
      if (visible && (GetWindow(visible, GW_OWNER) != owner ||
          Popup::get(visible)->dpi != dpi || Popup::get(visible)->dark != dark)) need(DestroyWindow(visible));
      if (!visible) Popup::create(owner, dpi, dark);
      auto* popup = Popup::get(visible);
      napi_value name;
      check(p_napi_create_string_utf8(env, "KiteAddressSuggestions", NAPI_AUTO_LENGTH, &name));
      if (popup->pick) p_napi_release_threadsafe_function(popup->pick, napi_tsfn_release);
      popup->pick = nullptr;
      check(p_napi_create_threadsafe_function(env, args[2], nullptr, name, 1, 1,
          nullptr, nullptr, nullptr, deliver, &popup->pick));
      check(p_napi_unref_threadsafe_function(env, popup->pick));
      popup->present(owner, anchor, std::move(entries), selected);
    }
    success = true;
  } catch (...) {
    if (visible && GetWindow(visible, GW_OWNER) == owner) DestroyWindow(visible);
  }
  napi_value result;
  return p_napi_get_boolean(env, success, &result) == napi_ok ? result : nullptr;
}
}  // namespace address_popup
