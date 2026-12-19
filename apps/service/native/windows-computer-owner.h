#pragma once
#include <windows.h>
#include <sddl.h>
#include <string>
#include <vector>
#pragma comment(lib, "advapi32.lib")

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
  std::wstring path = std::wstring(system, 2) + L"\\ProgramData\\agent-desktop\\" + sid + L"\\interaction.lock";
  LocalFree(sid);
  lease.value = CreateFileW(path.c_str(), GENERIC_READ, 0, nullptr, OPEN_EXISTING,
                            FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
  BY_HANDLE_FILE_INFORMATION info{};
  return lease.value != INVALID_HANDLE_VALUE && GetFileInformationByHandle(lease.value, &info)
      && !(info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY))
      && info.nNumberOfLinks == 1;
}

static bool processInstance(DWORD pid, const std::wstring& instance) {
  Handle process{OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid)};
  FILETIME birth{}, exit{}, kernel{}, user{};
  if (!process.value || !GetProcessTimes(process.value, &birth, &exit, &kernel, &user)) return false;
  ULONGLONG ticks = (ULONGLONG(birth.dwHighDateTime) << 32) | birth.dwLowDateTime;
  return instance == L"windows-proc-v1:" + std::to_wstring(ticks / 10000000) + L":"
                     + std::to_wstring(ticks % 10000000);
}


static bool owner(HWND window, DWORD pid, const std::wstring& instance) {
  DWORD current = 0;
  return IsWindowVisible(window) && !IsIconic(window) && IsWindowEnabled(window)
      && GetAncestor(window, GA_ROOT) == window && GetWindowThreadProcessId(window, &current)
      && current == pid && processInstance(pid, instance);
}
