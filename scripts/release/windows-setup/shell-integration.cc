#include "shell-integration.h"

#include <cwchar>
#include <iterator>
#include <memory>
#include <vector>

namespace {

#ifdef KITE_SETUP_FIXTURE
constexpr wchar_t registryPath[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\dev.kite-code.native.verification";
constexpr wchar_t linkName[] = L"\\Kite Verification.lnk";
constexpr wchar_t displayName[] = L"Kite Verification";
constexpr wchar_t mutexName[] = L"Local\\KiteSetupVerification";
constexpr wchar_t directoryStem[] = L"KiteVerificationSupport-";
#else
constexpr wchar_t registryPath[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\dev.kite-code.native";
constexpr wchar_t linkName[] = L"\\Kite.lnk";
constexpr wchar_t displayName[] = L"Kite";
constexpr wchar_t mutexName[] = L"Local\\KiteSetup";
constexpr wchar_t directoryStem[] = L"KiteSupport-";
#endif
constexpr wchar_t description[] = L"Kite";
constexpr wchar_t bootstrapSuffix[] = L"\\bin\\kite-desktop.exe";

const auto release = [](auto* object) { object->Release(); };

struct RegistryKey {
  HKEY value = nullptr;
  ~RegistryKey() { if (value) RegCloseKey(value); }
};

bool equals(const std::wstring& left, const std::wstring& right) {
  return _wcsicmp(left.c_str(), right.c_str()) == 0;
}

bool desktopResourcesPrefix(const std::wstring& prefix, const std::wstring& location) {
  return equals(prefix, location + L"\\resources\\app") ||
    equals(prefix, location + L"\\resources\\app-update");
}

std::wstring readString(HKEY key, const wchar_t* name) {
  std::vector<wchar_t> text(32768);
  DWORD bytes = static_cast<DWORD>(text.size() * sizeof(wchar_t));
  if (RegGetValueW(key, nullptr, name, RRF_RT_REG_SZ | RRF_NOEXPAND, nullptr, text.data(), &bytes) != ERROR_SUCCESS)
    return L"";
  return text.data();
}

bool ordinaryFile(const std::wstring& path) {
  const DWORD attributes = GetFileAttributesW(path.c_str());
  return attributes != INVALID_FILE_ATTRIBUTES &&
    !(attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT));
}

bool managed(const std::wstring& prefix) {
  return prefix.size() > 3 && prefix[1] == L':' && prefix[2] == L'\\' &&
    ordinaryFile(prefix + L"\\.kite-native-install.json") &&
    ordinaryFile(prefix + L"\\active") && ordinaryFile(prefix + bootstrapSuffix);
}

std::wstring prefixFromBootstrap(const std::wstring& path) {
  const size_t length = std::size(bootstrapSuffix) - 1;
  if (path.size() <= length + 3 || path[1] != L':' || path[2] != L'\\' ||
      _wcsicmp(path.c_str() + path.size() - length, bootstrapSuffix) != 0)
    return L"";
  return path.substr(0, path.size() - length);
}

bool supportHostInDirectory(const std::wstring& path, const std::wstring& parent) {
  if (path.empty() || parent.empty()) return false;
  const std::wstring base = parent + (parent.back() == L'\\' ? L"" : L"\\") + directoryStem;
  const auto nameSeparator = base.size() + 38;
  if (path.size() != nameSeparator + std::size(desktopExecutableName) ||
      _wcsnicmp(path.c_str(), base.c_str(), base.size()) != 0 ||
      path[nameSeparator] != L'\\' ||
      _wcsicmp(path.c_str() + nameSeparator + 1, desktopExecutableName) != 0) return false;
  GUID id{};
  return SUCCEEDED(CLSIDFromString(path.substr(base.size(), 38).c_str(), &id));
}

struct Shortcut {
  std::wstring path;
  IShellLinkW* link = nullptr;
  IPersistFile* file = nullptr;
  bool present = false;
  std::wstring target;
  bool kiteDescription = false;

  explicit Shortcut(const KNOWNFOLDERID& folder) {
    // Redirected shell folders can be offline. Keep each shortcut optional.
    try {
      path = knownFolder(folder) + linkName;
    } catch (const std::wstring&) {
      path.clear();
    }
  }
  ~Shortcut() {
    if (file) file->Release();
    if (link) link->Release();
  }
  bool open() {
    if (path.empty()) return false;
    if (FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&link))) ||
        FAILED(link->QueryInterface(IID_PPV_ARGS(&file)))) return false;
    const DWORD attributes = GetFileAttributesW(path.c_str());
    if (attributes == INVALID_FILE_ATTRIBUTES) return GetLastError() == ERROR_FILE_NOT_FOUND;
    if ((attributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) ||
        FAILED(file->Load(path.c_str(), STGM_READ))) return false;
    present = true;
    std::vector<wchar_t> old(32768);
    wchar_t label[128]{};
    if (FAILED(link->GetPath(old.data(), static_cast<int>(old.size()), nullptr, SLGP_RAWPATH)) ||
        FAILED(link->GetDescription(label, 128))) return false;
    target = old.data();
    kiteDescription = wcscmp(label, description) == 0;
    return true;
  }
};

bool updateShortcut(const KNOWNFOLDERID& folder, const DesktopRegistration& desktop, bool enabled,
                    bool existingOnly = false) {
  Shortcut shortcut(folder);
  if (!shortcut.open()) return false;
  const auto supportDirectory = supportParent(shortcut.target);
  const bool own = shortcut.kiteDescription &&
    (equals(shortcut.target, desktop.host) || !prefixFromBootstrap(shortcut.target).empty() ||
      supportHostInDirectory(shortcut.target, supportParent(supportDirectory)));
  if (existingOnly && (!shortcut.present || !own)) return true;
  if (!enabled) return !shortcut.present || !own || DeleteFileW(shortcut.path.c_str());
  if (shortcut.present && !own) return false;
  return SUCCEEDED(shortcut.link->SetPath(desktop.host.c_str())) &&
    SUCCEEDED(shortcut.link->SetDescription(description)) &&
    SUCCEEDED(shortcut.link->SetArguments(L"")) &&
    SUCCEEDED(shortcut.link->SetWorkingDirectory(desktop.prefix.c_str())) &&
    SUCCEEDED(shortcut.file->Save(shortcut.path.c_str(), TRUE));
}

bool removeShortcut(const KNOWNFOLDERID& folder, const DesktopRegistration& desktop) {
  Shortcut shortcut(folder);
  if (!shortcut.open()) return false;
  if (!shortcut.present || !shortcut.kiteDescription) return true;
  const bool own = equals(shortcut.target, desktop.host) ||
    equals(shortcut.target, desktop.prefix + bootstrapSuffix);
  return !own || DeleteFileW(shortcut.path.c_str());
}

bool setString(HKEY key, const wchar_t* name, const std::wstring& value) {
  return RegSetValueExW(key, name, 0, REG_SZ, reinterpret_cast<const BYTE*>(value.c_str()),
    static_cast<DWORD>((value.size() + 1) * sizeof(wchar_t))) == ERROR_SUCCESS;
}

bool setFlag(HKEY key, const wchar_t* name, DWORD value) {
  return RegSetValueExW(key, name, 0, REG_DWORD, reinterpret_cast<const BYTE*>(&value),
    sizeof(value)) == ERROR_SUCCESS;
}

} // namespace

std::wstring knownFolder(const KNOWNFOLDERID& folder, DWORD flags) {
  wchar_t* raw = nullptr;
  if (FAILED(SHGetKnownFolderPath(folder, flags, nullptr, &raw)))
    throw std::wstring(L"无法定位当前用户的 Windows 文件夹。");
  const std::unique_ptr<wchar_t, decltype(&CoTaskMemFree)> path(raw, CoTaskMemFree);
  std::wstring result(path.get());
  while (result.size() > 3 && result.back() == L'\\') result.pop_back();
  return result;
}

const wchar_t* integrationMutex() { return mutexName; }

std::wstring defaultDesktopLocation() {
  return knownFolder(FOLDERID_UserProgramFiles, KF_FLAG_DONT_VERIFY) + L'\\' + desktopFolderName;
}

std::wstring desktopHostPath(const std::wstring& location) {
  return location + L'\\' + desktopExecutableName;
}

std::wstring supportParent(const std::wstring& prefix) {
  if (prefix.size() <= 3 || prefix[1] != L':' || prefix[2] != L'\\') return L"";
  const size_t separator = prefix.find_last_of(L'\\');
  return prefix.substr(0, separator == 2 ? 3 : separator);
}

bool isSupportHost(const std::wstring& path, const std::wstring& prefix) {
  return isRootDesktopHost(path, prefix) || supportHostInDirectory(path, supportParent(prefix));
}

bool isRootDesktopHost(const std::wstring& path, const std::wstring& prefix) {
  const auto location = supportParent(supportParent(prefix));
  return !location.empty() && desktopResourcesPrefix(prefix, location) &&
    equals(path, desktopHostPath(location));
}

std::optional<DesktopRegistration> readDesktopRegistration() {
  RegistryKey key;
  const LSTATUS opened = RegOpenKeyExW(HKEY_CURRENT_USER, registryPath, 0, KEY_QUERY_VALUE, &key.value);
  if (opened == ERROR_FILE_NOT_FOUND) return std::nullopt;
  if (opened != ERROR_SUCCESS) throw std::wstring(L"无法读取 Kite 的 Windows 安装记录。");
  const auto host = readString(key.value, L"KiteHost");
  const auto location = readString(key.value, L"InstallLocation");
  const auto prefix = readString(key.value, L"KiteManagedPrefix");
  if (!isSupportHost(host, prefix) || location.empty() ||
      !(equals(prefix, location) || equals(prefix, location + L"\\client") ||
        desktopResourcesPrefix(prefix, location))) return std::nullopt;
  DWORD desktop = 0, bytes = sizeof(desktop);
  RegGetValueW(key.value, nullptr, L"KiteDesktopShortcut", RRF_RT_REG_DWORD, nullptr, &desktop, &bytes);
  return DesktopRegistration{location, prefix, host, desktop != 0};
}

std::wstring discoverDesktopLocation() {
  const auto registered = readDesktopRegistration();
  if (registered && (managed(registered->prefix) ||
      managed(registered->location + L"\\resources\\app") ||
      managed(registered->location + L"\\resources\\app-update"))) return registered->location;
  Shortcut menu(FOLDERID_Programs);
  if (menu.open() && menu.present && menu.kiteDescription) {
    const auto prefix = prefixFromBootstrap(menu.target);
    if (managed(prefix)) {
      const auto separator = prefix.find_last_of(L'\\');
      if (separator > 2 && _wcsicmp(prefix.c_str() + separator + 1, L"client") == 0)
        return prefix.substr(0, separator);
      return prefix;
    }
    const auto location = supportParent(menu.target);
    if (equals(menu.target, desktopHostPath(location)) &&
        (managed(location + L"\\resources\\app") || managed(location + L"\\resources\\app-update")))
      return location;
  }
  const auto fallback = defaultDesktopLocation();
  if (managed(fallback + L"\\resources\\app") || managed(fallback + L"\\resources\\app-update"))
    return fallback;
  return L"";
}

std::optional<BootFallback> readBootFallback(const DesktopRegistration& current, const wchar_t* candidate) {
  RegistryKey key;
  if (RegOpenKeyExW(HKEY_CURRENT_USER, registryPath, 0, KEY_QUERY_VALUE, &key.value) != ERROR_SUCCESS ||
      readString(key.value, L"KiteBootCandidate") != candidate ||
      !equals(readString(key.value, L"KiteBootSlot"), current.prefix)) return std::nullopt;
  const auto source = readString(key.value, L"KiteFallbackSource");
  const auto version = readString(key.value, L"KiteFallbackVersion");
  const auto prefix = supportParent(supportParent(source));
  if (!desktopResourcesPrefix(prefix, current.location) || equals(prefix, current.prefix) ||
      !isRootDesktopHost(current.host, prefix) || !managed(prefix) || version.empty())
    return std::nullopt;
  return BootFallback{{current.location, prefix, current.host, current.desktopShortcut}, source, version};
}

bool restoreBootSlot(const BootFallback& fallback) {
  RegistryKey key;
  if (RegOpenKeyExW(HKEY_CURRENT_USER, registryPath, 0, KEY_SET_VALUE | KEY_QUERY_VALUE,
                    &key.value) != ERROR_SUCCESS ||
      !setString(key.value, L"KiteManagedPrefix", fallback.previous.prefix) ||
      RegFlushKey(key.value) != ERROR_SUCCESS) return false;
  // The old slot is now authoritative even if the cosmetic metadata write fails.
  setString(key.value, L"DisplayVersion", fallback.version);
  finishBootCheck();
  return true;
}

bool pendingBootCheck(const DesktopRegistration& current) {
  RegistryKey key;
  if (RegOpenKeyExW(HKEY_CURRENT_USER, registryPath, 0, KEY_QUERY_VALUE, &key.value) != ERROR_SUCCESS)
    throw std::wstring(L"无法核对上次更新的启动状态。");
  return !readString(key.value, L"KiteBootCandidate").empty() &&
    equals(readString(key.value, L"KiteBootSlot"), current.prefix);
}

bool finishBootCheck() {
  RegistryKey key;
  return RegOpenKeyExW(HKEY_CURRENT_USER, registryPath, 0, KEY_SET_VALUE | KEY_QUERY_VALUE,
                       &key.value) == ERROR_SUCCESS &&
    setString(key.value, L"KiteBootCandidate", L"") && RegFlushKey(key.value) == ERROR_SUCCESS;
}

bool registerDesktop(const DesktopRegistration& desktop, const wchar_t* version,
                     const std::wstring& source, const wchar_t* candidate) {
  if (!isSupportHost(desktop.host, desktop.prefix) || !ordinaryFile(desktop.host) || !managed(desktop.prefix)) return false;
  RegistryKey key;
  if (RegCreateKeyExW(HKEY_CURRENT_USER, registryPath, 0, nullptr, REG_OPTION_NON_VOLATILE,
      KEY_SET_VALUE | KEY_QUERY_VALUE, nullptr, &key.value, nullptr) != ERROR_SUCCESS) return false;
  const auto command = L"\"" + desktop.host + L"\" --uninstall";
  const auto previousVersion = readString(key.value, L"DisplayVersion");
  return setString(key.value, L"KiteBootCandidate", L"") &&
    (source.empty() || (setString(key.value, L"KiteFallbackSource", source) &&
      setString(key.value, L"KiteFallbackVersion", previousVersion) &&
      setString(key.value, L"KiteBootSlot", desktop.prefix) &&
      setString(key.value, L"KiteBootCandidate", candidate))) &&
    setString(key.value, L"KiteHost", desktop.host) &&
    setString(key.value, L"InstallLocation", desktop.location) &&
    setString(key.value, L"DisplayVersion", version) &&
    setString(key.value, L"Publisher", L"Kite") &&
    setString(key.value, L"DisplayIcon", L"\"" + desktop.host + L"\",0") &&
    setString(key.value, L"UninstallString", command) &&
    setString(key.value, L"QuietUninstallString", command + L" --quiet") &&
    setFlag(key.value, L"NoModify", 1) && setFlag(key.value, L"NoRepair", 1) &&
    setFlag(key.value, L"KiteDesktopShortcut", desktop.desktopShortcut ? 1 : 0) &&
    setString(key.value, L"DisplayName", displayName) &&
    // This single value selects the boot slot. Commit it last and persist the hive.
    setString(key.value, L"KiteManagedPrefix", desktop.prefix) &&
    RegFlushKey(key.value) == ERROR_SUCCESS;
}

bool applyDesktopShortcuts(const DesktopRegistration& desktop, bool upgrade) {
  const bool menu = updateShortcut(FOLDERID_Programs, desktop, true);
  const bool icon = updateShortcut(FOLDERID_Desktop, desktop, upgrade || desktop.desktopShortcut, upgrade);
  return menu && icon;
}

bool unregisterDesktop(const DesktopRegistration& desktop) {
  const auto current = readDesktopRegistration();
  return current && equals(current->host, desktop.host) && equals(current->prefix, desktop.prefix) &&
    RegDeleteKeyW(HKEY_CURRENT_USER, registryPath) == ERROR_SUCCESS;
}

bool removeDesktopShortcuts(const DesktopRegistration& desktop) {
  const bool menu = removeShortcut(FOLDERID_Programs, desktop);
  const bool icon = removeShortcut(FOLDERID_Desktop, desktop);
  return menu && icon;
}
