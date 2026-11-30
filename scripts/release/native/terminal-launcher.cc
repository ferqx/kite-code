#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <aclapi.h>
#include <bcrypt.h>
#include <algorithm>
#include <string>
#include <set>
#include <vector>
#include <stdexcept>
#include <utility>
#include "../../../packages/agent/src/platform/windows-runtime-files.h"
#ifdef KITE_NATIVE_LAUNCHER
#include "native-bootstrap-certificate.h"
#endif
#ifdef KITE_ELECTRON_BOOTSTRAP
#include "kite-electron-bootstrap.h"
#endif

#ifndef KITE_TERMINAL_VERIFIER_SHA256
#error The trusted builder must bind the exact verifier SHA256.
#endif
#ifndef KITE_TERMINAL_VERIFIER_SIZE
#error The trusted builder must bind the exact verifier size.
#endif

static void need(bool ok, const char* code = "terminal_launcher_denied") {
  if (!ok) throw std::runtime_error(code);
}
struct Handle {
  HANDLE value = INVALID_HANDLE_VALUE;
  explicit Handle(HANDLE h = INVALID_HANDLE_VALUE) : value(h) {}
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  Handle(Handle&& other) noexcept : value(other.value) { other.value = INVALID_HANDLE_VALUE; }
  ~Handle() { close(); }
  void close() {
    if (value != INVALID_HANDLE_VALUE && value != nullptr) CloseHandle(value);
    value = INVALID_HANDLE_VALUE;
  }
};
struct Local {
  void* value = nullptr;
  ~Local() { if (value) LocalFree(value); }
};
static std::wstring parent(const std::wstring& path) {
  if (path.size() == 3 && path[1] == L':' && path[2] == L'\\') return path;
  const auto at = path.find_last_of(L'\\');
  need(at != std::wstring::npos);
  return at == 2 ? path.substr(0, 3) : path.substr(0, at);
}
static std::wstring canonical(const std::wstring& path) {
  need(path.size() >= 3 && path.size() <= 32760 && path[1] == L':' && path[2] == L'\\');
  need(path.find(L'\0') == std::wstring::npos && path.find(L'/') == std::wstring::npos);
  wchar_t buffer[32768];
  const DWORD size = GetFullPathNameW(path.c_str(), 32768, buffer, nullptr);
  need(size && size < 32768 && std::wstring(buffer, size) == path);
  need(path.size() == 3 || path.back() != L'\\');
  for (size_t start = 3; start < path.size();) {
    const auto end = path.find(L'\\', start);
    const auto part = path.substr(start, end == std::wstring::npos ? end : end - start);
    need(!part.empty() && part.back() != L'.' && part.back() != L' ' && part.find(L':') == std::wstring::npos);
    if (end == std::wstring::npos) break;
    start = end + 1;
  }
  return path;
}
static BY_HANDLE_FILE_INFORMATION identity(HANDLE h, const std::wstring& path, bool directory) {
  BY_HANDLE_FILE_INFORMATION value{};
  need(GetFileInformationByHandle(h, &value));
  need(!(value.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT));
  need(!!(value.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == directory);
  if (!directory) need(value.nNumberOfLinks == 1);
  wchar_t buffer[32768];
  const DWORD length = GetFinalPathNameByHandleW(h, buffer, 32768, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
  need(length && length < 32768);
  const std::wstring actual(buffer, length);
  need(actual.rfind(L"\\\\?\\", 0) == 0 && actual.substr(4) == path);
  return value;
}
static bool same(const BY_HANDLE_FILE_INFORMATION& a, const BY_HANDLE_FILE_INFORMATION& b) {
  return a.dwVolumeSerialNumber == b.dwVolumeSerialNumber && a.nFileIndexHigh == b.nFileIndexHigh && a.nFileIndexLow == b.nFileIndexLow;
}
struct Policy {
  std::vector<unsigned char> user;
  PSID sid = nullptr;
  mutable std::vector<unsigned char> securityBytes = std::vector<unsigned char>(131072);
  Policy() {
    HANDLE raw = nullptr;
    need(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw));
    Handle token(raw);
    DWORD size = 0;
    GetTokenInformation(raw, TokenUser, nullptr, 0, &size);
    need(size && size <= 65536);
    user.resize(size);
    need(GetTokenInformation(raw, TokenUser, user.data(), size, &size));
    sid = reinterpret_cast<TOKEN_USER*>(user.data())->User.Sid;
    need(IsValidSid(sid));
  }
  void verify(HANDLE h) const {
    PSID owner = nullptr;
    PACL dacl = nullptr;
    DWORD needed = 0;
    // Read the original HANDLE's raw owner/DACL; do not resolve parent inheritance by name.
    need(GetKernelObjectSecurity(h, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      securityBytes.data(), static_cast<DWORD>(securityBytes.size()), &needed));
    need(needed >= SECURITY_DESCRIPTOR_MIN_LENGTH && needed <= securityBytes.size());
    BOOL present = FALSE, defaulted = FALSE;
    need(GetSecurityDescriptorOwner(securityBytes.data(), &owner, &defaulted));
    need(GetSecurityDescriptorDacl(securityBytes.data(), &present, &dacl, &defaulted) && present);
    need(owner && dacl && EqualSid(owner, sid));
    SECURITY_DESCRIPTOR_CONTROL control{};
    DWORD revision = 0;
    need(GetSecurityDescriptorControl(securityBytes.data(), &control, &revision));
    need(control & SE_DACL_PRESENT);
    need(dacl->AceCount <= 4096);
    for (DWORD i = 0; i < dacl->AceCount; ++i) {
      void* raw = nullptr;
      need(GetAce(dacl, i, &raw));
      const auto header = static_cast<ACE_HEADER*>(raw);
      const auto offset = static_cast<unsigned char*>(raw) - reinterpret_cast<unsigned char*>(dacl);
      need(offset >= sizeof(ACL) && offset + header->AceSize <= dacl->AclSize && header->AceSize >= sizeof(ACCESS_ALLOWED_ACE));
      need((header->AceType == ACCESS_ALLOWED_ACE_TYPE || header->AceType == ACCESS_DENIED_ACE_TYPE) && !(header->AceFlags & ~0x1f));
      const auto ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
      PSID principal = const_cast<DWORD*>(&ace->SidStart);
      need(IsValidSid(principal) && GetLengthSid(principal) <= header->AceSize - 8);
      if (header->AceType == ACCESS_ALLOWED_ACE_TYPE) {
        const bool privileged = EqualSid(principal, sid) || IsWellKnownSid(principal, WinLocalSystemSid) || IsWellKnownSid(principal, WinBuiltinAdministratorsSid);
        need(privileged || !(ace->Mask & ~0xa01200a9u));
      }
    }
  }
};
struct Pin {
  std::wstring path;
  Handle handle;
  BY_HANDLE_FILE_INFORMATION original;
  bool directory;
  Pin(std::wstring name, bool isDirectory, const Policy& policy, bool publicAcl)
    : path(std::move(name)), handle(CreateFileW(path.c_str(), READ_CONTROL | FILE_READ_ATTRIBUTES | (isDirectory ? FILE_TRAVERSE : GENERIC_READ),
        isDirectory ? FILE_SHARE_READ | FILE_SHARE_WRITE : FILE_SHARE_READ, nullptr, OPEN_EXISTING,
        FILE_FLAG_OPEN_REPARSE_POINT | (isDirectory ? FILE_FLAG_BACKUP_SEMANTICS : 0), nullptr)), directory(isDirectory) {
    if (handle.value == INVALID_HANDLE_VALUE) {
      const auto error = GetLastError();
      need(false, error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND
        ? "native_startup_file_missing" : "native_startup_file_unreadable");
    }
    original = identity(handle.value, path, directory);
    if (publicAcl) policy.verify(handle.value);
  }
  void verify(const Policy& policy, bool publicAcl) const {
    need(same(original, identity(handle.value, path, directory)));
    Pin current(path, directory, policy, publicAcl);
    need(same(original, current.original));
    if (publicAcl) policy.verify(handle.value);
  }
};
struct Hash {
  BCRYPT_ALG_HANDLE algorithm = nullptr;
  BCRYPT_HASH_HANDLE hash = nullptr;
  std::vector<unsigned char> object;
  Hash() {
    need(BCryptOpenAlgorithmProvider(&algorithm, BCRYPT_SHA256_ALGORITHM, nullptr, 0) == 0);
    DWORD size = 0, received = 0;
    if (BCryptGetProperty(algorithm, BCRYPT_OBJECT_LENGTH, reinterpret_cast<PUCHAR>(&size), sizeof(size), &received, 0) != 0 || !size || size > 65536) {
      BCryptCloseAlgorithmProvider(algorithm, 0); algorithm = nullptr; need(false);
    }
    object.resize(size);
    if (BCryptCreateHash(algorithm, &hash, object.data(), size, nullptr, 0, 0) != 0) {
      BCryptCloseAlgorithmProvider(algorithm, 0); algorithm = nullptr; need(false);
    }
  }
  ~Hash() { if (hash) BCryptDestroyHash(hash); if (algorithm) BCryptCloseAlgorithmProvider(algorithm, 0); }
};
static void verifyBytes(const Pin& file, unsigned long long expectedSize, const char* expected) {
  LARGE_INTEGER size{};
  need(GetFileSizeEx(file.handle.value, &size), "native_startup_file_unreadable");
  need(size.QuadPart >= 0 && static_cast<unsigned long long>(size.QuadPart) == expectedSize,
    "native_startup_integrity_mismatch");
  Hash hash;
  unsigned char buffer[65536];
  unsigned long long total = 0;
  for (;;) {
    DWORD count = 0;
    need(ReadFile(file.handle.value, buffer, sizeof(buffer), &count, nullptr));
    if (!count) break;
    total += count;
    need(total <= expectedSize && BCryptHashData(hash.hash, buffer, count, 0) == 0);
  }
  need(total == expectedSize);
  unsigned char digest[32];
  need(BCryptFinishHash(hash.hash, digest, sizeof(digest), 0) == 0);
  need(std::string(expected).size() == 64);
  const char* hex = "0123456789abcdef";
  for (size_t i = 0; i < 32; ++i)
    need(expected[2*i] == hex[digest[i] >> 4] && expected[2*i+1] == hex[digest[i] & 15],
      "native_startup_integrity_mismatch");
}
#if defined(KITE_DESKTOP_LAUNCHER) || defined(KITE_ELECTRON_BOOTSTRAP)
static std::wstring selectedDesktop(const Pin& active) {
  unsigned char bytes[67];
  DWORD count = 0;
  need(ReadFile(active.handle.value, bytes, sizeof(bytes), &count, nullptr));
#ifdef KITE_ELECTRON_BOOTSTRAP
  need(count == 65 && bytes[64] == '\n');
#else
  need(count == 66 && bytes[64] == '\n' && bytes[65] == '\n');
#endif
  std::wstring id;
  for (size_t i = 0; i < 64; ++i) {
    const unsigned char value = bytes[i];
    need((value >= '0' && value <= '9') || (value >= 'a' && value <= 'f'));
    id.push_back(value);
  }
  return id;
}
#endif
#ifdef KITE_ELECTRON_BOOTSTRAP
static void verifyElectron(const std::wstring& runtime, const Policy& policy, std::vector<Pin>& pinned,
                           bool desktop) {
  std::set<std::wstring> expected;
  for (const auto* directory : electronDirectories) {
    const auto path = *directory ? runtime + L"\\" + directory : runtime;
    pinned.emplace_back(path, true, policy, true);
    if (*directory) need(expected.insert(path).second);
  }
  for (const auto& file : electronFiles) {
    const auto path = runtime + L"\\" + file.path;
    need(expected.insert(path).second);
    pinned.emplace_back(path, false, policy, true);
    verifyBytes(pinned.back(), file.size, file.sha256);
  }
  // Windows can resolve DLLs and Electron resources before Node runs.
  for (const auto* directory : electronDirectories) {
    const auto path = *directory ? runtime + L"\\" + directory : runtime;
    WIN32_FIND_DATAW item{};
    const HANDLE list = FindFirstFileW((path + L"\\*").c_str(), &item);
    if (list == INVALID_HANDLE_VALUE) { need(GetLastError() == ERROR_FILE_NOT_FOUND); continue; }
    bool matches = true;
    do {
      const std::wstring name(item.cFileName);
      if (name != L"." && name != L".." && !expected.erase(path + L"\\" + name))
        matches = desktop && !windowsRuntimeLoadName(name) &&
          (!*item.cAlternateFileName || !windowsRuntimeLoadName(item.cAlternateFileName)) && matches;
    } while (FindNextFileW(list, &item));
    const bool ended = GetLastError() == ERROR_NO_MORE_FILES;
    need(FindClose(list) && ended, "native_startup_file_unreadable");
    need(matches, "windows_runtime_load_conflict");
  }
  need(expected.empty(), "native_startup_file_missing");
}
#endif
// MSVC argv rules: double every backslash before a quote and before the closing quote.
static std::wstring quoted(const std::wstring& argument) {
  std::wstring result = L"\"";
  size_t slashes = 0;
  for (const wchar_t ch : argument) {
    if (ch == L'\\') { ++slashes; continue; }
    result.append(ch == L'\"' ? slashes * 2 + 1 : slashes, L'\\');
    slashes = 0;
    result += ch;
  }
  result.append(slashes * 2, L'\\');
  result += L'\"';
  return result;
}
static BOOL WINAPI consoleControl(DWORD event) {
  // A handler, rather than inherited IGNORE_CTRL_C, keeps only this parent alive.
  return event == CTRL_C_EVENT || event == CTRL_BREAK_EVENT;
}
struct Attributes {
  std::vector<unsigned char> storage;
  LPPROC_THREAD_ATTRIBUTE_LIST list = nullptr;
  Attributes() {
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
    need(size && size <= 65536);
    storage.resize(size);
    list = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.data());
    need(InitializeProcThreadAttributeList(list, 1, 0, &size));
  }
  ~Attributes() { if (list) DeleteProcThreadAttributeList(list); }
};
#ifdef KITE_NATIVE_LAUNCHER
static bool hasHiddenDesktopStderr() {
  const auto error = GetStdHandle(STD_ERROR_HANDLE);
  DWORD mode = 0;
  return GetFileType(error) == FILE_TYPE_CHAR && !GetConsoleMode(error, &mode);
}
static bool startupCode(std::string_view code) {
  if (code.empty() || code.size() > 81 || code.front() < 'a' || code.front() > 'z') return false;
  for (const char value : code)
    if (!((value >= 'a' && value <= 'z') || (value >= '0' && value <= '9') || value == '_')) return false;
  return true;
}
static void showStartupFailure(std::string_view code, DWORD exit = 0) {
  if (!startupCode(code)) code = "native_startup_failed";
  if (code == "terminal_launcher_denied") code = "native_launcher_denied";
  std::wstring message;
  if (code == "native_startup_file_missing")
    message = L"Kite 缺少启动所需的文件。请重新运行安装包修复。";
  else if (code == "native_startup_integrity_mismatch" || code == "native_bundle_identity_mismatch" ||
           code == "terminal_bundle_identity_mismatch")
    message = L"Kite 的运行文件与安装包不一致。请重新运行安装包修复。";
  else if (code == "windows_runtime_load_conflict")
    message = L"安装目录中有文件会干扰 Kite 加载运行时。请核对安装目录后重试。";
  else if (code == "native_startup_file_unreadable" || code == "artifact_scope_denied" ||
           code == "windows_path_security_denied" || code == "native_bundle_unavailable" ||
           code == "terminal_bundle_unavailable")
    message = L"Kite 无法读取启动所需的文件。请检查安装目录的文件权限和占用状态。";
  else if (code == "native_windows_bootstrap_close_unknown")
    message = L"Kite 无法确认启动进程已安全结束。请检查正在运行的 Kite 进程。";
  else if (code == "native_startup_process_failed" || code == "native_startup_process_exited")
    message = L"Windows 未能完成 Kite 运行时启动。";
  else
    message = L"Kite 未能通过启动检查。若重试仍失败，请提供下方错误代码。";
  message += L"\n\n错误代码：" + std::wstring(code.begin(), code.end());
  if (exit) message += L"\n进程退出码：" + std::to_wstring(exit);
  const auto ui = LoadLibraryExW(L"user32.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
  if (ui) {
    const auto show = reinterpret_cast<decltype(&MessageBoxW)>(GetProcAddress(ui, "MessageBoxW"));
    if (show)
      show(nullptr, message.c_str(), L"Kite 无法启动", MB_OK | MB_ICONERROR | MB_SETFOREGROUND);
    FreeLibrary(ui);
  }
}
struct DesktopStartupOutput {
  Handle reader;
  std::string pending;
  bool overflow = false;
  bool presented = false;
  bool reported = false;
  void read() {
    if (reader.value == INVALID_HANDLE_VALUE) return;
    char bytes[4096];
    for (unsigned batch = 0; batch < 16; ++batch) {
      DWORD ready = 0, count = 0;
      if (!PeekNamedPipe(reader.value, nullptr, 0, nullptr, &ready, nullptr) || !ready ||
          !ReadFile(reader.value, bytes, (std::min<DWORD>)(ready, sizeof(bytes)), &count, nullptr) || !count)
        return;
      for (DWORD i = 0; i < count; ++i) {
        if (bytes[i] == '\n') {
          if (!overflow) {
            if (!pending.empty() && pending.back() == '\r') pending.pop_back();
            constexpr std::string_view prefix = "KITE_DESKTOP_STARTUP_FAILURE ";
            if (pending == "KITE_DESKTOP_STARTUP_PRESENTED") presented = true;
            else if (!presented && !reported && pending.rfind(prefix, 0) == 0) {
              const auto code = std::string_view(pending).substr(prefix.size());
              if (startupCode(code)) {
                reported = true;
                showStartupFailure(code);
              }
            }
          }
          pending.clear();
          overflow = false;
        } else if (!overflow) {
          if (pending.size() < 128) pending.push_back(bytes[i]);
          else overflow = true;
        }
      }
    }
  }
};
#endif
int wmain(int argc, wchar_t** argv) {
#ifdef KITE_NATIVE_LAUNCHER
  bool showDesktopErrors = false;
#endif
  try {
    wchar_t module[32768];
    const DWORD length = GetModuleFileNameW(nullptr, module, 32768);
    need(length && length < 32768);
    const std::wstring modulePath(module, length);
#ifdef KITE_NATIVE_LAUNCHER
    showDesktopErrors = modulePath.substr(modulePath.find_last_of(L'\\') + 1) == L"kite-desktop.exe" &&
      hasHiddenDesktopStderr();
#endif
    for (const wchar_t* name : {L"NODE_PATH", L"NODE_OPTIONS", L"NODE_COMPILE_CACHE", L"NODE_V8_COVERAGE",
         L"NODE_REDIRECT_WARNINGS", L"BUN_OPTIONS", L"BUN_BE_BUN", L"ELECTRON_RUN_AS_NODE", L"KITE_BOOTSTRAP_CWD"
#ifdef KITE_ELECTRON_BOOTSTRAP
         , L"CHROME_CRASHPAD_PIPE_NAME", L"CHROME_CRASHPAD_SERVER_URL", L"CHROME_LOG_FILE",
         L"ELECTRON_ENABLE_LOGGING", L"ELECTRON_LOG_FILE"
#endif
         }) {
      // Deleting an already absent variable is also a clean environment.
      need(SetEnvironmentVariableW(name, nullptr) || GetLastError() == ERROR_ENVVAR_NOT_FOUND);
    }
    need(SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32));
    need(SetConsoleCtrlHandler(nullptr, FALSE));
    need(SetConsoleCtrlHandler(consoleControl, TRUE));
    const auto executable = canonical(modulePath);
    const auto bin = parent(executable), root = parent(bin);
    need(bin.substr(bin.find_last_of(L'\\') + 1) == L"bin");
    const auto name = executable.substr(executable.find_last_of(L'\\') + 1);
#ifdef KITE_ELECTRON_BOOTSTRAP
#ifdef KITE_NATIVE_LAUNCHER
    need(name == L"kite-desktop.exe"
#ifndef KITE_DESKTOP_LAUNCHER
      || name == L"kite.exe" || name == L"kite-tui.exe"
#endif
    );
    const auto verifierPath = bin + L"\\native-verifier.mjs";
#else
    need(name == L"kite.exe" || name == L"kite-tui.exe");
    const auto verifierPath = bin + L"\\terminal-verifier.mjs";
#endif
#ifdef KITE_DESKTOP_LAUNCHER
    need(argc == 1);
#endif
#elif defined(KITE_DESKTOP_LAUNCHER)
    need(name == L"kite-desktop.exe" && argc == 1);
    const auto verifierPath = bin + L"\\native-verifier.js";
#elif defined(KITE_NATIVE_LAUNCHER)
    need(name == L"kite.exe" || name == L"kite-tui.exe" || name == L"kite-desktop.exe");
    const auto helperPath = bin + L"\\native-verifier.exe";
#else
    need(name == L"kite.exe" || name == L"kite-tui.exe");
    const auto helperPath = bin + L"\\terminal-verifier.exe";
#endif
    Policy policy;
    std::vector<Pin> ancestors;
    for (auto path = bin;; path = parent(path)) {
      need(ancestors.size() < 256);
      ancestors.emplace_back(path, true, policy, ancestors.size() < 2);
      if (parent(path) == path) break;
    }
    Pin self(executable, false, policy, true);
#ifdef KITE_ELECTRON_BOOTSTRAP
    Pin selector(bin + L"\\runtime-candidate", false, policy, true);
    const auto selected = selectedDesktop(selector);
    const auto releases = root + L"\\releases";
    const auto candidate = releases + L"\\" + selected;
    const auto runtime = candidate + L"\\electron";
    for (const auto& path : {releases, candidate}) ancestors.emplace_back(path, true, policy, true);
    const auto helperPath = runtime + L"\\electron.exe";
    Pin verifier(verifierPath, false, policy, true);
    verifyBytes(verifier, KITE_TERMINAL_VERIFIER_SIZE, KITE_TERMINAL_VERIFIER_SHA256);
    std::vector<Pin> electron;
    verifyElectron(runtime, policy, electron, name == L"kite-desktop.exe");
    wchar_t originalDirectory[32768];
    const DWORD cwdLength = GetCurrentDirectoryW(32768, originalDirectory);
    need(cwdLength && cwdLength < 32768 && SetEnvironmentVariableW(L"KITE_BOOTSTRAP_CWD", originalDirectory));
    need(SetEnvironmentVariableW(L"ELECTRON_RUN_AS_NODE", L"1"));
    for (const auto& asset : electron) asset.verify(policy, true);
    verifier.verify(policy, true);
    selector.verify(policy, true);
#elif defined(KITE_DESKTOP_LAUNCHER)
    Pin active(root + L"\\active", false, policy, true);
    const auto selected = selectedDesktop(active);
    const auto releases = root + L"\\releases";
    const auto candidate = releases + L"\\" + selected;
    const auto terminal = candidate + L"\\terminal";
    const auto runtime = terminal + L"\\runtime";
    for (const auto& path : {releases, candidate, terminal, runtime})
      ancestors.emplace_back(path, true, policy, true);
    const auto helperPath = runtime + L"\\bun.exe";
    Pin verifier(verifierPath, false, policy, true);
    verifyBytes(verifier, KITE_TERMINAL_VERIFIER_SIZE, KITE_TERMINAL_VERIFIER_SHA256);
    verifier.verify(policy, true);
#endif
#ifndef KITE_ELECTRON_BOOTSTRAP
    Pin helper(helperPath, false, policy, true);
#ifdef KITE_DESKTOP_LAUNCHER
    verifyBytes(helper, KITE_DESKTOP_RUNTIME_SIZE, KITE_DESKTOP_RUNTIME_SHA256);
#else
    verifyBytes(helper, KITE_TERMINAL_VERIFIER_SIZE, KITE_TERMINAL_VERIFIER_SHA256);
#endif
    helper.verify(policy, true);
#endif
    for (size_t i = 0; i < ancestors.size(); ++i) ancestors[i].verify(policy, i < 2);
    self.verify(policy, true);
    std::wstring command = quoted(helperPath);
#ifdef KITE_ELECTRON_BOOTSTRAP
    command += L" --no-global-search-paths " + quoted(verifierPath);
#elif defined(KITE_DESKTOP_LAUNCHER)
    command += L" --no-env-file --no-install " + quoted(L"--config=\\\\.\\NUL") + L" " +
      quoted(L"--tsconfig-override=\\\\.\\NUL") + L" " + quoted(verifierPath);
#endif
    command += L" " + quoted(name == L"kite.exe" ? L"cli" : name == L"kite-tui.exe" ? L"tui" : L"desktop") + L" " + quoted(root);
#ifdef KITE_NATIVE_LAUNCHER
    // Strong native owner remains alive through the actual helper exit.
    auto* certificate = new NativeBootstrapCertificate(policy.sid);
    command += L" " + quoted(certificate->path);
#endif
#ifdef KITE_DESKTOP_LAUNCHER
    command += L" " + quoted(L"--kite-native-candidate=" + selected);
#endif
    for (int i = 1; i < argc; ++i) command += L" " + quoted(argv[i]);
    need(command.size() < 32767);
    // Explicit inherited-handle allowlist preserves stdio without handing over any pin.
#ifdef KITE_NATIVE_LAUNCHER
    DesktopStartupOutput startupOutput;
    Handle startupWriter;
    if (showDesktopErrors) {
      need(CreatePipe(&startupOutput.reader.value, &startupWriter.value, nullptr, 0) &&
        SetHandleInformation(startupOutput.reader.value, HANDLE_FLAG_INHERIT, 0),
        "native_startup_process_failed");
    }
#endif
    std::vector<Handle> streams;
    std::vector<HANDLE> inherited;
    for (const DWORD id : {STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE}) {
      HANDLE original = GetStdHandle(id);
#ifdef KITE_NATIVE_LAUNCHER
      if (showDesktopErrors && id == STD_ERROR_HANDLE) original = startupWriter.value;
#endif
      need(original && original != INVALID_HANDLE_VALUE);
      HANDLE duplicate = nullptr;
      need(DuplicateHandle(GetCurrentProcess(), original, GetCurrentProcess(), &duplicate, 0, TRUE, DUPLICATE_SAME_ACCESS));
      streams.emplace_back(duplicate);
      inherited.push_back(duplicate);
    }
    Attributes attributes;
    need(UpdateProcThreadAttribute(attributes.list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
      inherited.data(), inherited.size() * sizeof(HANDLE), nullptr, nullptr));
    STARTUPINFOEXW startup{};
    startup.StartupInfo.cb = sizeof(startup);
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = inherited[0];
    startup.StartupInfo.hStdOutput = inherited[1];
    startup.StartupInfo.hStdError = inherited[2];
    startup.lpAttributeList = attributes.list;
    PROCESS_INFORMATION child{};
    need(CreateProcessW(helperPath.c_str(), command.data(), nullptr, nullptr, TRUE,
      EXTENDED_STARTUPINFO_PRESENT
#ifdef KITE_DESKTOP_LAUNCHER
      | CREATE_NO_WINDOW
#endif
      , nullptr,
#ifdef KITE_ELECTRON_BOOTSTRAP
      runtime.c_str(),
#else
      nullptr,
#endif
      &startup.StartupInfo, &child), "native_startup_process_failed");
    Handle process(child.hProcess), thread(child.hThread);
#ifdef KITE_NATIVE_LAUNCHER
    startupWriter.close();
    streams.clear();
    try { certificate->bind(process.value); }
    catch (...) { while (WaitForSingleObject(process.value, INFINITE) != WAIT_OBJECT_0) Sleep(10); certificate->close(); throw; }
#endif
    // Unknown wait failure cannot release pins while this exact helper may still consume them.
#ifdef KITE_NATIVE_LAUNCHER
    if (showDesktopErrors) {
      for (DWORD state; (state = WaitForSingleObject(process.value, 50)) != WAIT_OBJECT_0;) {
        startupOutput.read();
        if (state == WAIT_FAILED) Sleep(10);
      }
      startupOutput.read();
    } else
#endif
      while (WaitForSingleObject(process.value, INFINITE) != WAIT_OBJECT_0) Sleep(10);
    DWORD exit = 1;
    need(GetExitCodeProcess(process.value, &exit));
#ifdef KITE_NATIVE_LAUNCHER
    certificate->close();
    delete certificate;
    if (showDesktopErrors && exit && !startupOutput.presented && !startupOutput.reported)
      showStartupFailure("native_startup_process_exited", exit);
#endif
    return static_cast<int>(exit);
  } catch (...) {
#ifdef KITE_NATIVE_LAUNCHER
    const char message[] = "native_launcher_denied\r\n";
    if (showDesktopErrors) {
      try { throw; }
      catch (const std::exception& error) { showStartupFailure(error.what()); }
      catch (...) { showStartupFailure("native_startup_failed"); }
    }
#else
    const char message[] = "terminal_launcher_denied\r\n";
#endif
    DWORD written = 0;
    WriteFile(GetStdHandle(STD_ERROR_HANDLE), message, sizeof(message) - 1, &written, nullptr);
    return 1;
  }
}
