#define NOMINMAX
#include <windows.h>
#include <oleacc.h>
#include <sddl.h>
#include <uiautomation.h>
#include <wrl/client.h>
#include <cstdio>
#include <string>
#include <vector>
#pragma comment(lib, "advapi32.lib")

using Microsoft::WRL::ComPtr;
using Element = IUIAutomationElement;
using std::wstring;

// The caller supplies only a host-observed window, process instance and name.
// Never invoke, focus, send input, or try a second mechanism after Expand.
static int reject(const char* code, const char* kind, bool attempted = false) {
  printf("{\"command\":\"expand\",\"ok\":false,\"error\":{\"code\":\"%s\","
         "\"details\":{\"kind\":\"%s\",\"mechanisms\":[\"ExpandCollapsePattern.Expand\"]},"
         "\"disposition\":{\"delivery\":\"%s\",\"retry\":\"unsafe\"}}}\n",
         code, kind, attempted ? "delivery_uncertain" : "not_delivered");
  return 1;
}

struct Handle {
  HANDLE value = INVALID_HANDLE_VALUE;
  ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
};

// Share agent-desktop's per-user Windows interaction lease. The preceding
// snapshot establishes the private directory. Never create or write the file.
static bool acquire(Handle& lease) {
  wchar_t system[MAX_PATH]{};
  if (!GetSystemWindowsDirectoryW(system, MAX_PATH) || system[1] != L':') return false;
  Handle token;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.value)) return false;
  DWORD size = 0;
  GetTokenInformation(token.value, TokenUser, nullptr, 0, &size);
  std::vector<BYTE> buffer(size);
  if (!size || !GetTokenInformation(token.value, TokenUser, buffer.data(), size, &size)) return false;
  LPWSTR sid = nullptr;
  if (!ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(buffer.data())->User.Sid, &sid)) return false;
  wstring path = wstring(system, 2) + L"\\ProgramData\\agent-desktop\\" + sid + L"\\interaction.lock";
  LocalFree(sid);
  lease.value = CreateFileW(path.c_str(), GENERIC_READ, 0, nullptr, OPEN_EXISTING,
                            FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
  BY_HANDLE_FILE_INFORMATION info{};
  return lease.value != INVALID_HANDLE_VALUE && GetFileInformationByHandle(lease.value, &info)
      && !(info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY))
      && info.nNumberOfLinks == 1;
}

static bool owner(HWND window, DWORD pid, const wstring& instance) {
  DWORD current = 0;
  if (!IsWindowVisible(window) || IsIconic(window) || !IsWindowEnabled(window)
      || GetAncestor(window, GA_ROOT) != window || !GetWindowThreadProcessId(window, &current)
      || current != pid) return false;
  Handle process{OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid)};
  FILETIME birth{}, exit{}, kernel{}, user{};
  if (!process.value || !GetProcessTimes(process.value, &birth, &exit, &kernel, &user)) return false;
  ULONGLONG ticks = (ULONGLONG(birth.dwHighDateTime) << 32) | birth.dwLowDateTime;
  return instance == L"windows-proc-v1:" + std::to_wstring(ticks / 10000000) + L":"
                     + std::to_wstring(ticks % 10000000);
}

struct Property : VARIANT {
  Property(Element* node, PROPERTYID id) {
    VariantInit(this);
    if (FAILED(node->GetCurrentPropertyValueEx(id, TRUE, this))) VariantClear(this);
  }
  ~Property() { VariantClear(this); }
  wstring text() const { return vt == VT_BSTR ? wstring(bstrVal, SysStringLen(bstrVal)) : L""; }
};

// A generic UIA MenuButton can mean a menu, combo box or inline disclosure.
// Require independent Chromium ARIA and MSAA evidence, including explicit
// collapsed state and a plain push button with no popup bit.
static bool inlineButton(Element* node, const wstring& name) {
  CONTROLTYPEID type = 0;
  BOOL enabled = FALSE, password = TRUE;
  if (FAILED(node->get_CurrentControlType(&type)) || type != UIA_ButtonControlTypeId
      || FAILED(node->get_CurrentIsEnabled(&enabled)) || !enabled
      || FAILED(node->get_CurrentIsPassword(&password)) || password
      || Property(node, UIA_NamePropertyId).text() != name
      || Property(node, UIA_FrameworkIdPropertyId).text() != L"Chrome"
      || Property(node, UIA_AriaRolePropertyId).text() != L"button") return false;
  Property role(node, UIA_LegacyIAccessibleRolePropertyId);
  Property state(node, UIA_LegacyIAccessibleStatePropertyId);
  if (role.vt != VT_I4 || role.lVal != ROLE_SYSTEM_PUSHBUTTON || state.vt != VT_I4
      || !(state.lVal & STATE_SYSTEM_COLLAPSED)
      || (state.lVal & (STATE_SYSTEM_HASPOPUP | STATE_SYSTEM_EXPANDED | STATE_SYSTEM_UNAVAILABLE
                       | STATE_SYSTEM_PROTECTED))) return false;
  auto aria = L";" + Property(node, UIA_AriaPropertiesPropertyId).text() + L";";
  return aria.find(L";expanded=false;") != wstring::npos
      && aria.find(L"haspopup") == wstring::npos && aria.find(L";disabled=true;") == wstring::npos;
}

static int expand(HWND window, DWORD pid, const wstring& instance, const wstring& name) {
  Handle lease;
  if (!acquire(lease)) return reject("POLICY_DENIED", "lease_unavailable");
  if (!owner(window, pid, instance)) return reject("STALE_REF", "native_window_owner_changed");
  ComPtr<IUIAutomation2> api;
  ComPtr<Element> root;
  if (FAILED(CoCreateInstance(CLSID_CUIAutomation8, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&api)))
      || FAILED(api->put_AutoSetFocus(FALSE)) || FAILED(api->ElementFromHandle(window, &root)) || !root)
    return reject("POLICY_DENIED", "focus_unreadable");
  BOOL autoFocus = TRUE;
  if (FAILED(api->get_AutoSetFocus(&autoFocus)) || autoFocus)
    return reject("POLICY_DENIED", "focus_unreadable");
  VARIANT value{};
  value.vt = VT_BSTR;
  value.bstrVal = SysAllocStringLen(name.data(), static_cast<UINT>(name.size()));
  ComPtr<IUIAutomationCondition> condition;
  HRESULT hr = api->CreatePropertyCondition(UIA_NamePropertyId, value, &condition);
  VariantClear(&value);
  ComPtr<IUIAutomationElementArray> matches;
  int count = 0;
  ComPtr<Element> button;
  if (FAILED(hr) || !condition || FAILED(root->FindAll(TreeScope_Descendants, condition.Get(), &matches))
      || !matches || FAILED(matches->get_Length(&count)) || count != 1
      || FAILED(matches->GetElement(0, &button)) || !button)
    return reject("AMBIGUOUS_TARGET", "identity_not_unique");
  ComPtr<IUIAutomationExpandCollapsePattern> pattern;
  ExpandCollapseState state;
  if (!inlineButton(button.Get(), name)
      || FAILED(button->GetCurrentPatternAs(UIA_ExpandCollapsePatternId, IID_PPV_ARGS(&pattern)))
      || !pattern || FAILED(pattern->get_CurrentExpandCollapseState(&state))
      || state != ExpandCollapseState_Collapsed)
    return reject("POLICY_DENIED", "inline_disclosure_unproven");
  HWND foreground = GetForegroundWindow();
  if (!foreground || !owner(window, pid, instance) || GetForegroundWindow() != foreground)
    return reject("STALE_REF", "focus_unreadable");
  if (FAILED(pattern->Expand())) return reject("ACTION_FAILED", "post_action_verification", true);
  for (int i = 0; i < 25; i++) {
    if (!owner(window, pid, instance) || GetForegroundWindow() != foreground) break;
    if (SUCCEEDED(pattern->get_CurrentExpandCollapseState(&state)) && state == ExpandCollapseState_Expanded
        && GetForegroundWindow() == foreground) {
      puts("{\"command\":\"expand\",\"ok\":true,\"data\":{\"disposition\":{\"delivery\":\"delivered_verified\"}}}");
      return 0;
    }
    Sleep(20);
  }
  return reject("ACTION_FAILED", "post_action_verification", true);
}

int wmain(int argc, wchar_t** argv) {
  if (argc != 4 || FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return 2;
  char bytes[4097];
  const auto size = fread(bytes, 1, sizeof(bytes), stdin);
  if (!size || size == sizeof(bytes)) return 2;
  wstring name(size, 0);
  int len = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, bytes, static_cast<int>(size),
                                name.data(), static_cast<int>(size));
  if (len <= 0) return 2;
  name.resize(len);
  int result = expand(reinterpret_cast<HWND>(_wcstoui64(argv[1], nullptr, 10)),
                      wcstoul(argv[2], nullptr, 10), argv[3], name);
  CoUninitialize();
  return result;
}
