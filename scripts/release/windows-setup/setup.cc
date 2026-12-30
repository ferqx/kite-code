#include <windows.h>
#include <tlhelp32.h>
#include <bcrypt.h>
#include <sddl.h>
#include <shellapi.h>
#include <shlobj.h>
#include <zstd.h>

#include <algorithm>
#include <array>
#include <charconv>
#include <cwchar>
#include <iterator>
#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "location-dialog.h"
#include "payload.h"
#include "shell-integration.h"

namespace {

const wchar_t title[] = L"安装 Kite";

struct Handle {
  HANDLE value;
  explicit Handle(HANDLE handle) : value(handle) {}
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  Handle(Handle&& other) noexcept : value(std::exchange(other.value, nullptr)) {}
  ~Handle() { close(); }
  explicit operator bool() const { return value && value != INVALID_HANDLE_VALUE; }
  void close() {
    if (*this) CloseHandle(value);
    value = nullptr;
  }
};

void require(bool success, const wchar_t* message) {
  if (!success) throw std::wstring(message);
}

struct Bytes {
  const unsigned char* data;
  DWORD size;
};

Bytes resource(WORD id) {
  const HRSRC entry = FindResourceW(nullptr, MAKEINTRESOURCEW(id), RT_RCDATA);
  require(entry != nullptr, L"安装文件缺少所需资源。");
  const DWORD size = SizeofResource(nullptr, entry);
  const auto* data = static_cast<const unsigned char*>(LockResource(LoadResource(nullptr, entry)));
  require(size != 0 && data != nullptr, L"无法读取安装资源。");
  return {data, size};
}

bool matchesHash(Bytes bytes, const wchar_t* expected) {
  BCRYPT_ALG_HANDLE provider = nullptr;
  if (BCryptOpenAlgorithmProvider(&provider, BCRYPT_SHA256_ALGORITHM, nullptr, 0) != 0) return false;
  std::array<unsigned char, 32> digest{};
  unsigned char empty = 0;
  const NTSTATUS status = BCryptHash(provider, nullptr, 0, bytes.size ? const_cast<PUCHAR>(bytes.data) : &empty,
                                    bytes.size, digest.data(), static_cast<ULONG>(digest.size()));
  BCryptCloseAlgorithmProvider(provider, 0);
  if (status != 0) return false;
  const wchar_t hex[] = L"0123456789abcdef";
  for (size_t i = 0; i < digest.size(); ++i) {
    if (expected[2 * i] != hex[digest[i] >> 4] || expected[2 * i + 1] != hex[digest[i] & 15])
      return false;
  }
  return true;
}

void reportBytes(SetupProgress* progress, ULONGLONG& previous, uint64_t bytes, uint64_t total) {
  if (!progress || !progress->visible()) return;
  const auto now = GetTickCount64();
  if (bytes && bytes != total && now - previous < 125) return;
  previous = now;
  progress->count(bytes, total, SetupCount::bytes);
  progress->pump();
}

std::wstring temporaryDirectory() {
  std::vector<wchar_t> path(32768);
  const DWORD size = GetTempPathW(static_cast<DWORD>(path.size()), path.data());
  require(size >= 3 && size < path.size(), L"无法定位当前用户的安装暂存目录。");
  std::wstring directory(path.data(), size);
  while (directory.size() > 3 && directory.back() == L'\\') directory.pop_back();
  return directory;
}

void verifyPhysicalPath(const std::wstring& path, HANDLE handle, bool directory) {
  FILE_ATTRIBUTE_TAG_INFO attributes{};
  require(GetFileInformationByHandleEx(handle, FileAttributeTagInfo, &attributes, sizeof(attributes)) &&
          bool(attributes.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) == directory &&
          !(attributes.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT), L"安装文件或目录的类型无效。");
  std::vector<wchar_t> buffer(32768);
  const DWORD count = GetFinalPathNameByHandleW(handle, buffer.data(), static_cast<DWORD>(buffer.size()), 0);
  require(count > 4 && count < buffer.size() && wcsncmp(buffer.data(), L"\\\\?\\", 4) == 0,
          L"无法核对安装暂存目录。");
  if (_wcsicmp(path.c_str(), buffer.data() + 4) != 0)
    throw std::wstring(L"安装暂存目录包含路径别名。\n\n") + path + L"\n" + (buffer.data() + 4);
}

Handle pinDirectory(const std::wstring& path);

struct Stage {
  std::wstring path;
  bool owned = false;
  std::vector<Handle> runtimeDirectoryPins;
  void createRuntimeDirectories() {
    runtimeDirectoryPins.reserve(std::size(runtimeDirectories));
    for (const auto* directory : runtimeDirectories) {
      const auto nested = path + L"\\" + directory;
      require(CreateDirectoryW(nested.c_str(), nullptr), L"无法创建运行时暂存目录。");
      auto original = pinDirectory(nested);
      require(static_cast<bool>(original), L"无法锁定运行时暂存目录。");
      verifyPhysicalPath(nested, original.value, true);
      runtimeDirectoryPins.push_back(std::move(original));
    }
  }
  bool clean() {
    if (!owned) return true;
    auto root = pinDirectory(path);
    if (!root) return false;
    try { verifyPhysicalPath(path, root.value, true); }
    catch (...) { return false; }
    bool succeeded = true;
    const auto removed = [&succeeded](BOOL result) {
      if (!result) {
        const DWORD error = GetLastError();
        if (error != ERROR_FILE_NOT_FOUND && error != ERROR_PATH_NOT_FOUND) succeeded = false;
      }
    };
    for (const wchar_t* file : {L"bundle.tar.zst", L"install.mjs", L"uninstall.mjs",
                              L"install.log", L"recovery.bin", desktopExecutableName}) {
      removed(DeleteFileW((path + L"\\" + file).c_str()));
    }
    while (!runtimeDirectoryPins.empty()) {
      // Delete only beneath the directories this stage created and pinned.
      const std::wstring_view directory(runtimeDirectories[runtimeDirectoryPins.size() - 1]);
      for (const auto& file : runtimeFiles) {
        const std::wstring_view relative(file.path);
        if (relative.substr(0, relative.find_last_of(L'\\')) != directory) continue;
        const auto target = path + L"\\" + file.path;
        // The image section can outlive the signalled installer process briefly.
        BOOL deleted = DeleteFileW(target.c_str());
        for (int attempt = 0; !deleted && attempt < 10 && relative == L"runtime\\node.exe"; ++attempt) {
          const auto error = GetLastError();
          if (error != ERROR_ACCESS_DENIED && error != ERROR_SHARING_VIOLATION) break;
          Sleep(50);
          deleted = DeleteFileW(target.c_str());
        }
        removed(deleted);
      }
      runtimeDirectoryPins.pop_back();
      removed(RemoveDirectoryW((path + L"\\" + directory.data()).c_str()));
    }
    root.close();
    removed(RemoveDirectoryW(path.c_str()));
    if (succeeded) owned = false;
    return succeeded;
  }
  ~Stage() { clean(); }
};

void createStage(Stage& stage, const std::wstring& parent,
                 const wchar_t* stem = L".kite-desktop-setup-") {
  HANDLE raw = nullptr;
  require(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw), L"无法识别当前用户。");
  Handle token(raw);
  DWORD size = 0;
  GetTokenInformation(token.value, TokenUser, nullptr, 0, &size);
  require(size && size <= 65536, L"无法识别当前用户。");
  std::vector<unsigned char> info(size);
  require(GetTokenInformation(token.value, TokenUser, info.data(), size, &size), L"无法识别当前用户。");
  wchar_t* sid = nullptr;
  require(ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(info.data())->User.Sid, &sid),
          L"无法读取当前用户权限。");
  std::unique_ptr<wchar_t, decltype(&LocalFree)> userSid(sid, LocalFree);
  const std::wstring descriptor = std::wstring(L"O:") + sid + L"D:P(A;OICI;FA;;;" + sid + L")(A;OICI;FA;;;SY)";
  PSECURITY_DESCRIPTOR rawDescriptor = nullptr;
  require(ConvertStringSecurityDescriptorToSecurityDescriptorW(descriptor.c_str(), SDDL_REVISION_1,
          &rawDescriptor, nullptr), L"无法创建私有安装暂存目录。");
  std::unique_ptr<void, decltype(&LocalFree)> security(rawDescriptor, LocalFree);
  SECURITY_ATTRIBUTES attributes{sizeof(SECURITY_ATTRIBUTES), security.get(), FALSE};
  GUID id{};
  wchar_t text[40]{};
  require(SUCCEEDED(CoCreateGuid(&id)) && StringFromGUID2(id, text, 40),
          L"无法创建唯一的安装暂存目录。");
  stage.path = parent + (parent.back() == L'\\' ? L"" : L"\\") + stem + text;
  require(CreateDirectoryW(stage.path.c_str(), &attributes), L"无法创建私有安装暂存目录。");
  stage.owned = true;
}

#ifdef KITE_SETUP_FIXTURE
void checkpoint(const wchar_t* phase);
bool fixtureFault(const wchar_t* phase);
#endif
void writeFile(const std::wstring& path, Bytes bytes, SetupProgress* progress = nullptr) {
  const Handle file(CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW,
                               FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  require(static_cast<bool>(file), L"无法写入安装暂存文件。");
  DWORD offset = 0;
  ULONGLONG previous = 0;
  if (bytes.size) reportBytes(progress, previous, 0, bytes.size);
  while (offset < bytes.size) {
    const DWORD amount = (std::min)(bytes.size - offset, DWORD{1024 * 1024});
    DWORD count = 0;
    require(WriteFile(file.value, bytes.data + offset, amount, &count, nullptr) && count == amount,
            L"无法写入完整安装暂存文件，请检查磁盘空间。");
    offset += count;
#ifdef KITE_SETUP_FIXTURE
    if (progress && offset < bytes.size && path.size() >= 14 &&
        path.compare(path.size() - 14, 14, L"bundle.tar.zst") == 0) {
      checkpoint(L"partial-write");
      if (fixtureFault(L"disk-full")) throw std::wstring(L"安装暂存磁盘空间不足。");
    }
#endif
    if (offset < bytes.size) reportBytes(progress, previous, offset, bytes.size);
  }
  require(FlushFileBuffers(file.value), L"无法保存安装暂存文件。");
  if (bytes.size) reportBytes(progress, previous, offset, bytes.size);
}

Handle pin(const std::wstring& path) {
  return Handle(CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                            FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
}

Handle pinDirectory(const std::wstring& path) {
  return Handle(CreateFileW(path.c_str(), FILE_READ_ATTRIBUTES | FILE_TRAVERSE, FILE_SHARE_READ | FILE_SHARE_WRITE,
      nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
}

void readVerifiedFile(const std::wstring& path, const Handle& file, DWORD size,
                      const wchar_t* hash, std::vector<unsigned char>& contents) {
  require(static_cast<bool>(file), L"无法锁定已验证的安装文件。");
  verifyPhysicalPath(path, file.value, false);
  BY_HANDLE_FILE_INFORMATION info{};
  require(GetFileInformationByHandle(file.value, &info) && info.nNumberOfLinks == 1 &&
      !info.nFileSizeHigh && info.nFileSizeLow == size, L"安装文件身份无效。");
  contents.resize(size);
  DWORD offset = 0;
  while (offset < size) {
    const DWORD amount = (std::min)(size - offset, DWORD{1024 * 1024});
    DWORD count = 0;
    require(ReadFile(file.value, contents.data() + offset, amount, &count, nullptr) && count == amount,
        L"无法读取完整的安装文件。");
    offset += count;
  }
  require(matchesHash({contents.data(), size}, hash), L"安装文件校验失败。");
}

#include "recovery-runtime.h"

void extractRuntime(Bytes archive, Stage& stage, SetupProgress& progress) {
  stage.createRuntimeDirectories();
  std::unique_ptr<ZSTD_DCtx, decltype(&ZSTD_freeDCtx)> decoder(ZSTD_createDCtx(), ZSTD_freeDCtx);
  require(decoder != nullptr &&
          !ZSTD_isError(ZSTD_DCtx_setParameter(decoder.get(), ZSTD_d_windowLogMax, 27)),
          L"无法初始化安装包解压。");
  ZSTD_inBuffer input{archive.data, archive.size, 0};
  std::vector<unsigned char> contents(runtimeFiles[0].size);
  std::vector<unsigned char> block(ZSTD_DStreamOutSize());
  const size_t count = std::size(runtimeFiles);
  const size_t end = runtimeFiles[count - 1].offset + runtimeFiles[count - 1].size;
  size_t offset = 0;
  size_t current = 0;
  ULONGLONG previous = 0;
  reportBytes(&progress, previous, 0, end);
  while (current < count) {
    ZSTD_outBuffer output{block.data(), block.size(), 0};
    const size_t before = input.pos;
    const size_t result = ZSTD_decompressStream(decoder.get(), &output, &input);
    require(!ZSTD_isError(result) && (input.pos != before || output.pos != 0),
            L"无法解压包内运行时。");
    const size_t blockEnd = offset + output.pos;
    while (current < count) {
      const auto& file = runtimeFiles[current];
      const auto fileStart = file.offset;
      if (fileStart > blockEnd) break;
      const size_t fileEnd = fileStart + file.size;
      const size_t first = (std::max)(offset, fileStart);
      const size_t last = (std::min)(blockEnd, fileEnd);
      if (last > first) {
        std::copy_n(block.data() + (first - offset), last - first,
            contents.data() + (first - fileStart));
      }
      if (blockEnd < fileEnd) break;
      const Bytes bytes{contents.data(), file.size};
      require(matchesHash(bytes, file.hash), L"包内运行时校验失败。");
      writeFile(stage.path + L"\\" + file.path, bytes);
      if (++current < count) contents.resize(runtimeFiles[current].size);
    }
    offset = blockEnd;
    require(result != 0 || current == count, L"安装包中的运行时不完整。");
    reportBytes(&progress, previous, (std::min)(offset, end), end);
  }
}

std::wstring saveInstallLog(const std::wstring& location, const SetupProgress& progress,
                            const std::wstring& message, bool upgrade) {
  SYSTEMTIME time{};
  GetLocalTime(&time);
  wchar_t timestamp[32]{};
  swprintf_s(timestamp, L"%04u-%02u-%02u %02u:%02u:%02u", unsigned(time.wYear),
      unsigned(time.wMonth), unsigned(time.wDay), unsigned(time.wHour),
      unsigned(time.wMinute), unsigned(time.wSecond));
  const auto summary = std::wstring(L"Kite Windows Setup\r\n时间 ") + timestamp +
      L"\r\n操作 " + (upgrade ? L"更新" : L"安装") +
      L"\r\n安装目录 " + location + L"\r\n制品 " + expectedCandidate +
      L"\r\n\r\n" + progress.history() + L"\r\n" + message + L"\r\n";
  const int size = WideCharToMultiByte(CP_UTF8, 0, summary.data(), static_cast<int>(summary.size()),
                                      nullptr, 0, nullptr, nullptr);
  if (size <= 0) return L"";
  std::vector<unsigned char> contents(static_cast<size_t>(size) + 3);
  contents[0] = 0xef;
  contents[1] = 0xbb;
  contents[2] = 0xbf;
  if (!WideCharToMultiByte(CP_UTF8, 0, summary.data(), static_cast<int>(summary.size()),
          reinterpret_cast<char*>(contents.data() + 3), size, nullptr, nullptr)) return L"";
  for (const bool fallback : {false, true}) {
    try {
      const auto parent = fallback ? temporaryDirectory() : knownFolder(FOLDERID_LocalAppData);
      const auto parentPin = pinDirectory(parent);
      require(static_cast<bool>(parentPin), L"无法访问安装日志目录。");
      verifyPhysicalPath(parent, parentPin.value, true);
      Stage log;
      createStage(log, parent, L"KiteSetupLog-");
      const auto folderPin = pinDirectory(log.path);
      require(static_cast<bool>(folderPin), L"无法锁定安装日志目录。");
      verifyPhysicalPath(log.path, folderPin.value, true);
      const auto path = log.path + L"\\install.log";
      writeFile(path, {contents.data(), static_cast<DWORD>(contents.size())});
      log.owned = false;
      return path;
    } catch (const std::wstring&) {
      // A full or redirected volume must not hide the original failure.
    }
  }
  return L"";
}

std::wstring quote(const std::wstring& text) {
  require(!text.empty() && text.back() != L'\\' && text.find(L'"') == text.npos, L"安装路径无效。");
  return L"\"" + text + L"\"";
}

std::vector<wchar_t> installEnvironment(const std::wstring& stage) {
  wchar_t windows[MAX_PATH]{};
  const UINT count = GetWindowsDirectoryW(windows, MAX_PATH);
  require(count >= 3 && count < MAX_PATH, L"无法定位 Windows 系统目录。");
  const std::wstring system(windows);
  const std::wstring entries[] = {
    L"APPDATA=" + stage,
    L"HOME=" + stage, L"LOCALAPPDATA=" + stage,
    L"PATH=" + system + L"\\System32;" + system,
    L"SystemDrive=" + system.substr(0, 2), L"SystemRoot=" + system,
    L"TEMP=" + stage, L"TMP=" + stage, L"USERPROFILE=" + stage, L"WINDIR=" + system,
    L"XDG_CONFIG_HOME=" + stage,
  };
  std::vector<wchar_t> block;
  for (const auto& entry : entries) {
    block.insert(block.end(), entry.begin(), entry.end());
    block.push_back(L'\0');
  }
  block.push_back(L'\0');
  return block;
}

struct ScriptStep {
  std::string_view id;
  const wchar_t* title;
  SetupCount unit = SetupCount::checkedFiles;
  SetupProgressRange range{};
};
// Only measured work advances within a range. The result page replaces the bar
// after the final integration and cleanup work returns.
constexpr ScriptStep scriptSteps[] = {
  {"location", L"正在检查安装目录", SetupCount::checkedFiles, {25, 25}},
  {"decode", L"正在解压安装包", SetupCount::checkedFiles, {30, 30}},
  {"archive", L"正在校验包内文件", SetupCount::checkedFiles, {35, 55}},
  {"write", L"正在写入并验证应用文件", SetupCount::writtenFiles, {55, 83}},
  {"rollback", L"正在回收本次安装的暂存文件"},
  {"publish", L"正在启用已安装的版本", SetupCount::checkedFiles, {83, 83}},
  {"verify", L"正在检查已安装的文件"},
  {"wait", L"正在等待应用文件解除占用"},
  {"replace", L"正在移除旧版应用文件", SetupCount::removedEntries, {83, 90}},
  {"remove", L"正在移除应用文件", SetupCount::removedEntries, {20, 90}},
};

bool validScriptCode(const std::wstring& code);

struct ScriptOutput {
  std::string pending;
  std::wstring last;
  const ScriptStep* phase = nullptr;
  const ScriptStep* displayed = nullptr;
  uint64_t completed = 0;
  uint64_t total = 0;
  bool measured = false;
  bool changed = false;
  bool overflow = false;

  void accept(std::string_view line, SetupProgress& progress) {
    constexpr std::string_view stage = "KITE_SETUP_PHASE ";
    constexpr std::string_view count = "KITE_SETUP_PROGRESS ";
    constexpr std::string_view diagnostic = "KITE_SETUP_DIAGNOSTIC ";
    if (line.substr(0, stage.size()) == stage) {
      const auto name = line.substr(stage.size());
      for (const auto& step : scriptSteps) if (name == step.id && phase != &step) {
        phase = &step;
        displayed = nullptr;
        measured = false;
        changed = true;
        progress.record(std::wstring(line.begin(), line.end()));
        break;
      }
    } else if (phase && line.substr(0, count.size()) == count) {
      const auto fields = line.substr(count.size());
      const auto nameEnd = fields.find(' ');
      if (nameEnd == fields.npos || fields.substr(0, nameEnd) != phase->id) return;
      const char* start = fields.data() + nameEnd + 1;
      const char* end = fields.data() + fields.size();
      uint64_t next = 0, size = 0;
      const auto first = std::from_chars(start, end, next);
      if (first.ec != std::errc{} || first.ptr == end || *first.ptr != ' ') return;
      const auto second = std::from_chars(first.ptr + 1, end, size);
      if (second.ec != std::errc{} || second.ptr != end || size > UINT32_MAX || next > UINT32_MAX ||
          (phase->id == "verify" ? size != 0 : size == 0 || next > size) ||
          (phase->id != "verify" && phase->id != "archive" && phase->id != "write" &&
           phase->id != "replace" && phase->id != "remove") ||
          (measured && (next < completed || total != size))) return;
      completed = next;
      total = size;
      measured = changed = true;
      progress.record(std::wstring(line.begin(), line.end()));
    } else if (line.substr(0, diagnostic.size()) == diagnostic) {
      const std::wstring code(line.begin() + diagnostic.size(), line.end());
      if (validScriptCode(code)) progress.record(std::wstring(line.begin(), line.end()));
    }
  }

  void read(HANDLE file, SetupProgress& progress, bool final = false) {
    char buffer[4096]{};
    DWORD count = 0;
    for (unsigned reads = 0; final || reads < 16; ++reads) {
      if (!ReadFile(file, buffer, sizeof(buffer), &count, nullptr)) {
        if (final && GetLastError() != ERROR_HANDLE_EOF) last.clear();
        break;
      }
      if (!count) break;
      for (DWORD index = 0; index < count; ++index) {
        const char character = buffer[index];
        if (character == '\n') {
          if (overflow) last.clear();
          else if (!pending.empty()) {
            if (pending.back() == '\r') pending.pop_back();
            if (!pending.empty()) {
              accept(pending, progress);
              // All protocol tokens and receipts are ASCII. Raw diagnostics are never displayed.
              last.assign(pending.begin(), pending.end());
            }
          }
          pending.clear();
          overflow = false;
        } else if (!overflow) {
          if (pending.size() == sizeof(buffer)) overflow = true;
          else pending.push_back(character);
        }
      }
    }
    if (changed && phase) {
      if (phase != displayed) {
        if (phase->id == "remove") progress.step(2, L"移除应用");
        progress.stage(phase->title, phase->range);
        displayed = phase;
      }
      if (measured) progress.count(completed, total, phase->unit);
      changed = false;
    }
    progress.pump();
  }
};

struct LocationUnavailable {
  std::wstring detail;
};

struct SetupScratchInUse {};
struct SetupFilesInUse { std::wstring detail; };
struct SetupInstallFailed {
  std::wstring detail;
};

void reportFailure(const std::wstring& message);

#ifdef KITE_SETUP_FIXTURE
// Only isolated verification installers have interruption points.
bool fixtureFault(const wchar_t* phase) {
  wchar_t requested[64]{};
  const auto length = GetEnvironmentVariableW(L"KITE_SETUP_FIXTURE_FAULT", requested, 64);
  return length && length < 64 && wcscmp(requested, phase) == 0;
}
void checkpoint(const wchar_t* phase) {
  if (fixtureFault(phase)) {
    reportFailure(std::wstring(L"fixture interruption: ") + phase);
    TerminateProcess(GetCurrentProcess(), 73);
  }
}
#else
#define checkpoint(phase) ((void)0)
#endif

struct ScriptResult {
  DWORD code;
  std::wstring output;
};

ScriptResult runScript(const std::wstring& stage, const wchar_t* scriptName, DWORD scriptSize,
                       const wchar_t* hash, const std::wstring& parameters, SetupProgress& progress) {
  const auto runtimeRoot = stage + L"\\runtime";
  const auto node = runtimeRoot + L"\\node.exe";
  const auto script = stage + L"\\" + scriptName;
  const auto scriptPin = pin(script);
  std::vector<Handle> runtimePins;
  runtimePins.reserve(std::size(runtimeDirectories) + std::size(runtimeFiles));
  for (const auto* directory : runtimeDirectories) {
    const auto path = stage + L"\\" + directory;
    runtimePins.push_back(pinDirectory(path));
    require(static_cast<bool>(runtimePins.back()), L"无法锁定运行时暂存目录。");
    verifyPhysicalPath(path, runtimePins.back().value, true);
  }
  {
    std::vector<unsigned char> contents;
    for (const auto& file : runtimeFiles) {
      const auto path = stage + L"\\" + file.path;
      runtimePins.push_back(pin(path));
      readVerifiedFile(path, runtimePins.back(), file.size, file.hash, contents);
    }
    readVerifiedFile(script, scriptPin, scriptSize, hash, contents);
  }
  const std::wstring command = quote(node) + L" --no-global-search-paths " + quote(script) + L" " + parameters;
  std::vector<wchar_t> arguments(command.begin(), command.end());
  arguments.push_back(L'\0');
  auto env = installEnvironment(stage);
  SECURITY_ATTRIBUTES inherited{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
  const auto logPath = stage + L"\\install.log";
  const Handle log(CreateFileW(logPath.c_str(), GENERIC_READ | GENERIC_WRITE,
      FILE_SHARE_READ, &inherited, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
  const Handle nullIn(CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE,
      &inherited, OPEN_EXISTING, 0, nullptr));
  const Handle observer(log ? CreateFileW(logPath.c_str(), GENERIC_READ,
      FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr) : nullptr);
  require(log && nullIn && observer, L"无法建立安装进程的输出。");

  SIZE_T bytes = 0;
  InitializeProcThreadAttributeList(nullptr, 2, 0, &bytes);
  require(bytes > 0, L"无法初始化安装进程。");
  std::vector<unsigned char> attributeBytes(bytes);
  auto* attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attributeBytes.data());
  require(InitializeProcThreadAttributeList(attributes, 2, 0, &bytes), L"无法初始化安装进程。");
  const std::unique_ptr<_PROC_THREAD_ATTRIBUTE_LIST, decltype(&DeleteProcThreadAttributeList)>
    attributeGuard(attributes, DeleteProcThreadAttributeList);
  HANDLE handles[] = {log.value, nullIn.value};
  DWORD64 mitigation = PROCESS_CREATION_MITIGATION_POLICY_IMAGE_LOAD_PREFER_SYSTEM32_ALWAYS_ON |
      PROCESS_CREATION_MITIGATION_POLICY_IMAGE_LOAD_NO_REMOTE_ALWAYS_ON;
  require(UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles,
              sizeof(handles), nullptr, nullptr) &&
          UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_MITIGATION_POLICY, &mitigation,
              sizeof(mitigation), nullptr, nullptr), L"无法限制安装进程。");
  STARTUPINFOEXW startup{};
  startup.StartupInfo.cb = sizeof(startup);
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = nullIn.value;
  startup.StartupInfo.hStdOutput = log.value;
  startup.StartupInfo.hStdError = log.value;
  startup.lpAttributeList = attributes;

  const Handle job(CreateJobObjectW(nullptr, nullptr));
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  require(job && SetInformationJobObject(job.value, JobObjectExtendedLimitInformation, &limits,
          sizeof(limits)), L"无法建立安装进程的回收范围。");
  PROCESS_INFORMATION child{};
  require(CreateProcessW(node.c_str(), arguments.data(), nullptr, nullptr, TRUE,
          CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT,
          env.data(), runtimeRoot.c_str(), &startup.StartupInfo, &child), L"无法启动包内安装程序。");
  const Handle process(child.hProcess);
  const Handle thread(child.hThread);
  if (!AssignProcessToJobObject(job.value, process.value) || ResumeThread(thread.value) == DWORD(-1)) {
    TerminateProcess(process.value, 1);
    WaitForSingleObject(process.value, INFINITE);
    throw std::wstring(L"无法在受控范围内启动安装进程。");
  }
  ScriptOutput output;
  DWORD state = WaitForSingleObject(process.value, progress.visible() ? 125 : INFINITE);
  while (state == WAIT_TIMEOUT) {
    output.read(observer.value, progress);
    state = WaitForSingleObject(process.value, 125);
  }
  DWORD exit = 1;
  require(state == WAIT_OBJECT_0 && GetExitCodeProcess(process.value, &exit),
          L"安装进程结果未知，请检查安装目录。");
  output.read(observer.value, progress, true);
  if (output.overflow || !output.pending.empty()) output.last.clear();
  progress.record(L"安装进程退出码 " + std::to_wstring(exit));
  return {exit, output.last};
}

struct Installed {
  std::wstring prefix;
  bool cleaned;
};

std::wstring lastScriptLine(const std::wstring& output) {
  const auto last = output.find_last_not_of(L"\r\n");
  if (last == output.npos) return L"";
  const auto separator = output.find_last_of(L'\n', last);
  const auto first = separator == output.npos ? 0 : separator + 1;
  return output.substr(first, last - first + 1);
}

bool validScriptCode(const std::wstring& code) {
  return !code.empty() && code.size() <= 81 && code[0] >= L'a' && code[0] <= L'z' &&
    std::all_of(code.begin(), code.end(), [](wchar_t value) {
      return (value >= L'a' && value <= L'z') || (value >= L'0' && value <= L'9') || value == L'_';
    });
}

std::wstring scriptFailureCode(const std::wstring& output, std::wstring* original = nullptr) {
  const auto line = lastScriptLine(output);
  const std::wstring prefix = L"KITE_SETUP_FAILURE ";
  if (line.compare(0, prefix.size(), prefix) != 0) return L"operation_failed";
  const auto separator = line.find(L' ', prefix.size());
  const auto code = line.substr(prefix.size(), separator - prefix.size());
  if (!validScriptCode(code)) return L"operation_failed";
  if (separator != line.npos) {
    const auto cause = line.substr(separator + 1);
    if (!validScriptCode(cause)) return L"operation_failed";
    if (original) *original = cause;
  }
  return code;
}

bool setupFilesInUse(const std::wstring& code) {
  return code == L"native_windows_candidate_in_use" || code == L"windows_installation_files_in_use";
}

// A matching image is a hint, never proof of lock ownership or permission to kill it.
std::wstring filesInUseHint(const std::wstring& prefix) {
  std::wstring hint = L"请从通知区域退出 Kite。若已退出，请检查后台任务或访问安装目录的程序。";
  const Handle snapshot(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
  PROCESSENTRY32W entry{sizeof(PROCESSENTRY32W)};
  if (prefix.empty() || !snapshot || !Process32FirstW(snapshot.value, &entry)) return hint;
  const auto root = prefix + L"\\";
  std::wstring images;
  unsigned count = 0;
  std::vector<wchar_t> path(32768);
  do {
    if (_wcsicmp(entry.szExeFile, L"electron.exe") &&
        _wcsicmp(entry.szExeFile, L"kite-desktop.exe") &&
        _wcsicmp(entry.szExeFile, L"Kite 沙盒服务.exe") &&
        _wcsicmp(entry.szExeFile, L"Install Kite Sandbox Server.exe") &&
        _wcsicmp(entry.szExeFile, L"Uninstall Kite Sandbox Server.exe") &&
        _wcsicmp(entry.szExeFile, L"kite-windows-runner.exe")) continue;
    const Handle process(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, entry.th32ProcessID));
    DWORD size = static_cast<DWORD>(path.size());
    if (!process || !QueryFullProcessImageNameW(process.value, 0, path.data(), &size) ||
        size <= root.size() || _wcsnicmp(path.data(), root.c_str(), root.size())) continue;
    if (++count <= 2) {
      if (!images.empty()) images += L"、";
      images += std::wstring(entry.szExeFile) + L" (PID " + std::to_wstring(entry.th32ProcessID) + L")";
    }
  } while (Process32NextW(snapshot.value, &entry));
  if (count) hint += L"\n安装目录中的进程：" + images;
  if (count > 2) hint += L" 等 " + std::to_wstring(count) + L" 个";
  return hint;
}

Installed install(const std::wstring& location, SetupProgress& progress,
                  const std::wstring& previousPrefix, bool trial, bool returning) {
  const auto parent = temporaryDirectory();
  const auto parentPin = pinDirectory(parent);
  require(static_cast<bool>(parentPin), L"无法访问当前用户的安装暂存位置。");
  verifyPhysicalPath(parent, parentPin.value, true);
  progress.stage(L"正在验证安装包");
  progress.pump();
  const auto archive = resource(101);
  const auto script = resource(102);
  require(matchesHash(archive, archiveHash) && matchesHash(script, scriptHash), L"安装文件校验失败。");

  Stage stage;
  createStage(stage, parent);
  auto stagePin = pinDirectory(stage.path);
  require(static_cast<bool>(stagePin), L"无法锁定安装暂存目录。");
  verifyPhysicalPath(stage.path, stagePin.value, true);
  progress.stage(L"正在准备安装文件", {5, 15});
  progress.pump();
  extractRuntime(archive, stage, progress);
  const auto archivePath = stage.path + L"\\bundle.tar.zst";
  progress.stage(L"正在暂存安装文件", {15, 25});
  writeFile(archivePath, archive, &progress);
  checkpoint(L"archive");
  writeFile(stage.path + L"\\install.mjs", script);
  progress.step(2, L"安装应用");
  progress.stage(L"正在检查安装目录", {25, 25});
  progress.pump();
  ScriptResult result;
  {
    const auto archivePin = pin(archivePath);
    require(static_cast<bool>(archivePin), L"无法锁定已验证的安装包。");
    const auto parameters = quote(archivePath) + L" " + archiveHash + L" " + quote(location) +
      (previousPrefix.empty() ? L"" : L" " + quote(previousPrefix)) + (trial ? L" trial" : returning ? L" return" : L"");
    result = runScript(stage.path, L"install.mjs", script.size, scriptHash, parameters, progress);
  }
  if (result.code == 3) throw LocationUnavailable{L"错误代码：" + scriptFailureCode(result.output)};
  const std::wstring receipt = L"KITE_DESKTOP_SETUP_OK " + std::wstring(expectedCandidate);
  const auto line = lastScriptLine(result.output);
  std::wstring prefix;
  if (line == receipt + L" desktop") prefix = location + L"\\resources\\app";
  else if (line == receipt + L" desktop-update") prefix = location + L"\\resources\\app-update";
  if (result.code != 0 || prefix.empty()) {
    std::wstring original;
    const auto code = scriptFailureCode(result.output, &original);
    progress.record(L"安装进程结果 " + code +
                    (original.empty() ? L"" : L" " + original));
    if (code == L"native_windows_scratch_in_use") throw SetupScratchInUse{};
    stagePin.close();
    const bool scratchCleaned = stage.clean();
    std::wstring detail;
    if (code == L"native_archive_rolled_back")
      detail = L"已回收本次写入的应用暂存文件。";
    if (code == L"native_archive_close_unknown")
      detail = L"应用暂存文件未能全部回收。请关闭正在访问安装目录的程序后重新运行安装程序。";
    if (code == L"native_windows_close_unknown")
      detail = L"安装文件的回收结果未确认。请关闭正在访问安装目录的程序后重新运行安装程序。";
    if (setupFilesInUse(code))
      detail = filesInUseHint(previousPrefix.empty() ? location : previousPrefix);
    if (!scratchCleaned) {
      if (!detail.empty()) detail += L"\n";
      detail += L"部分安装临时文件未能清理。";
    }
    if (!detail.empty()) detail += L"\n\n";
    detail += L"错误代码：" + (original.empty() ? code : original);
    if (!original.empty() && code != L"native_archive_rolled_back")
      detail += L"\n回收错误代码：" + code;
    if (setupFilesInUse(code)) throw SetupFilesInUse{std::move(detail)};
    throw SetupInstallFailed{std::move(detail)};
  }
  progress.stage(L"正在清理临时安装文件", {90, 90});
  progress.pump();
  stagePin.close();
  return {prefix, stage.clean()};
}

struct IntegrationLock {
  Handle mutex{CreateMutexW(nullptr, FALSE, integrationMutex())};
  IntegrationLock() {
    const DWORD state = mutex ? WaitForSingleObject(mutex.value, 0) : WAIT_FAILED;
    require(state == WAIT_OBJECT_0 || state == WAIT_ABANDONED,
            L"Kite 的安装或卸载正在进行。");
  }
  void release() { if (mutex) { ReleaseMutex(mutex.value); mutex.close(); } }
  ~IntegrationLock() { release(); }
};

#include "update-trial.h"

bool startHidden(const std::wstring& executable, const std::wstring& args, const std::wstring& cwd,
                 UpdateTrial* trial = nullptr, SetupProgress* progress = nullptr) {
  SECURITY_ATTRIBUTES inherited{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
  const Handle nullFile(CreateFileW(L"NUL", GENERIC_READ | GENERIC_WRITE,
      FILE_SHARE_READ | FILE_SHARE_WRITE, &inherited, OPEN_EXISTING, 0, nullptr));
  if (!nullFile) return false;
  SIZE_T size = 0;
  InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
  if (!size) return false;
  std::vector<unsigned char> storage(size);
  auto* attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.data());
  if (!InitializeProcThreadAttributeList(attributes, 1, 0, &size)) return false;
  const std::unique_ptr<_PROC_THREAD_ATTRIBUTE_LIST, decltype(&DeleteProcThreadAttributeList)>
    guard(attributes, DeleteProcThreadAttributeList);
  HANDLE stream = nullFile.value;
  if (!UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &stream,
                                  sizeof(stream), nullptr, nullptr)) return false;
  STARTUPINFOEXW startup{};
  startup.StartupInfo.cb = sizeof(startup);
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = stream;
  startup.StartupInfo.hStdOutput = stream;
  startup.StartupInfo.hStdError = stream;
  startup.lpAttributeList = attributes;
  std::wstring command = quote(executable);
  if (!args.empty()) command += L" " + args;
  PROCESS_INFORMATION child{};
  if (!CreateProcessW(executable.c_str(), command.data(), nullptr, nullptr, TRUE,
      CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT | (trial ? CREATE_SUSPENDED : 0), nullptr,
      cwd.empty() ? nullptr : cwd.c_str(), &startup.StartupInfo, &child)) return false;
  const Handle process(child.hProcess), thread(child.hThread);
  return !trial || trial->wait(process.value, thread.value, *progress);
}

std::wstring openDesktop(const std::wstring& prefix) {
  const auto launcher = prefix + L"\\bin\\kite-desktop.exe";
  const auto file = pin(launcher);
  if (!file) {
    const auto error = GetLastError();
    return error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND
      ? L"Kite 缺少启动器。请重新运行安装包修复。"
      : L"Windows 无法读取 Kite 启动器。请检查安装目录的权限和文件占用。";
  }
  verifyPhysicalPath(launcher, file.value, false);
  if (startHidden(launcher, L"", prefix)) return {};
  return L"Windows 无法启动 Kite 的进程。请从安装目录重试。";
}

std::wstring executablePath() {
  std::vector<wchar_t> path(32768);
  const DWORD size = GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size()));
  require(size && size < path.size(), L"无法识别 Kite 安装程序。");
  return std::wstring(path.data(), size);
}

bool deleteSupportHost(const std::wstring& path, const std::wstring& prefix) {
  if (!isSupportHost(path, prefix)) return false;
  if (!DeleteFileW(path.c_str()) && GetLastError() != ERROR_FILE_NOT_FOUND) return false;
  if (isRootDesktopHost(path, prefix)) return true;
  return RemoveDirectoryW(path.substr(0, path.find_last_of(L'\\')).c_str()) ||
    GetLastError() == ERROR_PATH_NOT_FOUND;
}

bool retireRunningHost(const std::wstring& path, const std::wstring& prefix) {
  if (!isSupportHost(path, prefix)) return false;
  wchar_t system[MAX_PATH]{};
  const UINT size = GetSystemDirectoryW(system, MAX_PATH);
  if (!size || size >= MAX_PATH) return false;
  const std::wstring executable = std::wstring(system) + L"\\WindowsPowerShell\\v1.0\\powershell.exe";
  FILETIME birth{}, exit{}, kernel{}, user{};
  if (!GetProcessTimes(GetCurrentProcess(), &birth, &exit, &kernel, &user)) return false;
  const auto creation = (static_cast<ULONGLONG>(birth.dwHighDateTime) << 32) | birth.dwLowDateTime;
  const std::wstring arguments = L"-NoProfile -NonInteractive -Command \""
    L"$p=Get-Process -Id " + std::to_wstring(GetCurrentProcessId()) +
    L" -ErrorAction SilentlyContinue; if($p -and $p.StartTime.ToFileTimeUtc() -eq " +
    std::to_wstring(creation) + L"){$p.WaitForExit()};"
    L"$f=$env:KITE_SETUP_RETIRED_HOST; [IO.File]::Delete($f);"
    L"[IO.Directory]::Delete([IO.Path]::GetDirectoryName($f))\"";
  const bool rootHost = isRootDesktopHost(path, prefix);
  const auto originalParent = path.substr(0, path.find_last_of(L'\\'));
  const auto parent = rootHost ? originalParent : supportParent(prefix);
  try {
    const auto parentPin = pinDirectory(parent);
    if (!parentPin) return false;
    verifyPhysicalPath(parent, parentPin.value, true);
    Stage stage;
    createStage(stage, parent, L".kite-desktop-retired-");
    const auto directory = pinDirectory(stage.path);
    if (!directory || !SetFileAttributesW(stage.path.c_str(), FILE_ATTRIBUTE_HIDDEN)) return false;
    verifyPhysicalPath(stage.path, directory.value, true);
    const auto moved = desktopHostPath(stage.path);
    // Detach this exact host while the integration lock is held. A subsequent
    // installer can reuse the original name without racing delayed cleanup.
    if (!MoveFileExW(path.c_str(), moved.c_str(), MOVEFILE_WRITE_THROUGH)) return false;
    stage.owned = false;
    const bool environment = SetEnvironmentVariableW(L"KITE_SETUP_RETIRED_HOST", moved.c_str());
    const bool started = environment && startHidden(executable, arguments, L"");
    if (environment) SetEnvironmentVariableW(L"KITE_SETUP_RETIRED_HOST", nullptr);
    if (!started) {
      stage.owned = MoveFileExW(moved.c_str(), path.c_str(), MOVEFILE_WRITE_THROUGH) != FALSE;
      return false;
    }
    return rootHost || RemoveDirectoryW(originalParent.c_str()) || GetLastError() == ERROR_PATH_NOT_FOUND;
  } catch (const std::wstring&) {
    return false;
  }
}

bool sameFile(const std::wstring& path, Bytes expected) {
  const auto file = pin(path);
  if (!file) return false;
  verifyPhysicalPath(path, file.value, false);
  LARGE_INTEGER size{};
  if (!GetFileSizeEx(file.value, &size) || size.QuadPart != expected.size) return false;
  std::vector<unsigned char> actual(expected.size);
  DWORD count = 0;
  return ReadFile(file.value, actual.data(), expected.size, &count, nullptr) &&
    count == expected.size && std::equal(actual.begin(), actual.end(), expected.data);
}

bool rootDesktopHostAvailable(const std::wstring& host,
                              const std::optional<DesktopRegistration>& previous, Bytes payload) {
  const auto attributes = GetFileAttributesW(host.c_str());
  if (attributes == INVALID_FILE_ATTRIBUTES) {
    const auto error = GetLastError();
    return error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND;
  }
  return !(attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) &&
    ((previous && _wcsicmp(previous->host.c_str(), host.c_str()) == 0) || sameFile(host, payload));
}

DesktopRegistration publishDesktop(const SetupSelection& selection, const Installed& installed,
                                   const std::optional<DesktopRegistration>& previous,
                                   const std::wstring& updateSource) {
  const auto& parent = selection.location;
  require(!parent.empty(), L"Windows 安装记录目录无效。");
  const auto parentPin = pinDirectory(parent);
  require(static_cast<bool>(parentPin), L"无法访问 Windows 安装记录目录。");
  verifyPhysicalPath(parent, parentPin.value, true);
  Stage support;
  createStage(support, parent);
  const auto directory = pinDirectory(support.path);
  require(static_cast<bool>(directory), L"无法锁定 Windows 安装记录目录。");
  verifyPhysicalPath(support.path, directory.value, true);
  const auto stagedHost = desktopHostPath(support.path);
  const auto payload = resource(104);
  require(payload.size > 2 && payload.data[0] == 'M' && payload.data[1] == 'Z',
          L"安装包中的桌面入口无效。");
  writeFile(stagedHost, payload);
  const auto host = desktopHostPath(selection.location);
  const bool present = GetFileAttributesW(host.c_str()) != INVALID_FILE_ATTRIBUTES;
  require(rootDesktopHostAvailable(host, previous, payload),
          L"安装目录已有同名文件，请保留原文件并选择 Kite 的安装目录。");
  if (!updateSource.empty()) stageRecovery(parent, installed.prefix, support);
  checkpoint(L"recovery-ready");
  require(MoveFileExW(stagedHost.c_str(), host.c_str(), MOVEFILE_WRITE_THROUGH |
            (present ? MOVEFILE_REPLACE_EXISTING : 0)), L"无法发布桌面启动程序，请退出 Kite 后重试。");
  checkpoint(L"host");
  DesktopRegistration record{selection.location, installed.prefix, host, selection.desktopShortcut};
  // The receipt can be retried with the same managed prefix if Windows registration is interrupted.
  require(registerDesktop(record, productVersion, updateSource, expectedCandidate),
          L"桌面文件已安装。Windows 应用登记未完成，请重新运行安装器。");
  checkpoint(L"registered");
  const auto saved = readDesktopRegistration();
  require(saved && saved->host == host && saved->prefix == installed.prefix,
          L"桌面文件已安装。Windows 应用登记未确认，请重新运行安装器。");
  return record;
}

void copyInstalledRuntime(const std::wstring& prefix, Stage& stage, SetupProgress& progress) {
  const auto root = prefix + L"\\releases\\" + expectedCandidate;
  const auto candidate = pinDirectory(root);
  require(static_cast<bool>(candidate), L"找不到此安装对应的卸载运行时。");
  verifyPhysicalPath(root, candidate.value, true);
  stage.createRuntimeDirectories();
  std::vector<unsigned char> contents;
  uint64_t total = 0;
  for (const auto& file : runtimeFiles) total += file.size;
  uint64_t completed = 0;
  ULONGLONG previous = 0;
  reportBytes(&progress, previous, 0, total);
  for (const auto& file : runtimeFiles) {
    const auto path = root + L"\\" + file.source;
    readVerifiedFile(path, pin(path), file.size, file.hash, contents);
    writeFile(stage.path + L"\\" + file.path, {contents.data(), file.size});
    completed += file.size;
    reportBytes(&progress, previous, completed, total);
  }
}

struct UninstallFilesInUse {};

void uninstallFiles(const std::wstring& prefix, SetupProgress& progress) {
  const DWORD attributes = GetFileAttributesW(prefix.c_str());
  if (attributes == INVALID_FILE_ATTRIBUTES &&
      (GetLastError() == ERROR_FILE_NOT_FOUND || GetLastError() == ERROR_PATH_NOT_FOUND)) return;
  const auto parent = temporaryDirectory();
  const auto parentPin = pinDirectory(parent);
  require(static_cast<bool>(parentPin), L"无法访问当前用户的卸载暂存目录。");
  verifyPhysicalPath(parent, parentPin.value, true);
  Stage stage;
  createStage(stage, parent);
  auto directory = pinDirectory(stage.path);
  require(static_cast<bool>(directory), L"无法锁定卸载暂存目录。");
  verifyPhysicalPath(stage.path, directory.value, true);
  progress.stage(L"正在准备卸载文件", {0, 10});
  progress.pump();
  const auto script = resource(105);
  require(matchesHash(script, uninstallHash), L"卸载程序校验失败。");
  // A restored selector can point to the older slot while this host carries
  // the new runtime inventory. Only copy the exact embedded runtime hashes.
  auto runtime = prefix;
  if (GetFileAttributesW((prefix + L"\\releases\\" + expectedCandidate).c_str()) ==
        INVALID_FILE_ATTRIBUTES && isRootDesktopHost(executablePath(), prefix)) {
    const auto resources = supportParent(prefix);
    runtime = resources + (_wcsicmp(prefix.c_str(), (resources + L"\\app").c_str()) == 0
      ? L"\\app-update" : L"\\app");
  }
  copyInstalledRuntime(runtime, stage, progress);
  writeFile(stage.path + L"\\uninstall.mjs", script);
  progress.stage(L"正在检查已安装的文件", {10, 10});
  progress.pump();
  const auto result = runScript(stage.path, L"uninstall.mjs", script.size, uninstallHash,
                                quote(prefix), progress);
  if (result.code || lastScriptLine(result.output) != L"KITE_DESKTOP_UNINSTALL_OK") {
    const auto code = scriptFailureCode(result.output);
    if (setupFilesInUse(code)) throw UninstallFilesInUse{};
    throw std::wstring(L"卸载未完成。\n\n错误代码：") + code;
  }
  progress.stage(L"正在清理临时卸载文件", {90, 90});
  progress.pump();
  directory.close();
  require(stage.clean(), L"应用文件已移除。暂存文件清理未完成，请重新运行卸载。");
}

void verifyUpdateSource(const DesktopRegistration& installed, const std::wstring& source);

// The helper runs in the installer sandbox. Pass the actual profile explicitly,
// since installEnvironment deliberately redirects USERPROFILE to the temporary stage.
void switchDesktopData(const std::wstring& runtime, const std::wstring& from,
                       const std::wstring& to, SetupProgress& progress, bool rollback = false) {
  const auto parent = temporaryDirectory();
  const auto parentPin = pinDirectory(parent);
  require(static_cast<bool>(parentPin), L"无法访问暂存目录。");
  verifyPhysicalPath(parent, parentPin.value, true);
  Stage stage;
  createStage(stage, parent);
  auto directory = pinDirectory(stage.path);
  require(static_cast<bool>(directory), L"无法锁定暂存目录。");
  verifyPhysicalPath(stage.path, directory.value, true);
  const auto script = resource(106);
  require(matchesHash(script, dataSwitchHash), L"数据切换程序校验失败。");
  if (rollback) {
    if (FindResourceW(nullptr, MAKEINTRESOURCEW(101), RT_RCDATA)) {
      const auto archive = resource(101);
      require(matchesHash(archive, archiveHash), L"恢复运行时校验失败。");
      extractRuntime(archive, stage, progress);
    } else loadRecovery(supportParent(supportParent(runtime)), stage);
  } else copyInstalledRuntime(runtime, stage, progress);
  writeFile(stage.path + L"\\uninstall.mjs", script);
#ifdef KITE_SETUP_FIXTURE
  wchar_t path[32768]{};
  const auto length = GetEnvironmentVariableW(L"USERPROFILE", path, 32768);
  require(length && length < 32768, L"缺少隔离测试目录。");
  const std::wstring home(path);
#else
  const auto home = knownFolder(FOLDERID_Profile);
  wchar_t path[32768]{};
  const auto length = GetEnvironmentVariableW(L"USERPROFILE", path, 32768);
  require(length && length < 32768 && !_wcsicmp(path, home.c_str()), L"当前用户目录与 Kite 数据目录不一致。");
#endif
  const auto result = runScript(stage.path, L"uninstall.mjs", script.size, dataSwitchHash,
      quote(from) + L" " + quote(to) + L" " + quote(home) + (rollback ? L" rollback" : L""), progress);
  require(!result.code && lastScriptLine(result.output) == L"KITE_DESKTOP_DATA_OK",
          L"无法确认此版本可以完整保留最新数据，已停止切换。请关闭所有 Kite 进程后重试，或使用原版本。");
  directory.close();
  stage.clean();
}

enum class BootResult { ready, closed, failed, unknown };

BootResult tryDesktop(const std::wstring& prefix, SetupProgress& progress) {
  // Missing entrypoints would otherwise leave the launcher's modal error open
  // until the trial watchdog kills the job. Full verification still runs on launch.
  const auto root = prefix + L"\\releases\\" + expectedCandidate;
  for (const auto* name : {L"\\electron\\electron.exe", L"\\app\\main.cjs", L"\\app\\profile-access.js"}) {
    const auto path = root + name;
    const auto entry = pin(path);
    if (!entry) return BootResult::failed;
    verifyPhysicalPath(path, entry.value, false);
  }
  const auto launcher = prefix + L"\\bin\\kite-desktop.exe";
  const auto file = pin(launcher);
  if (!file) return BootResult::failed;
  verifyPhysicalPath(launcher, file.value, false);
  UpdateTrial trial;
  if (!trial.prepare()) return BootResult::unknown;
  const bool healthy = startHidden(launcher, L"", prefix, &trial, &progress);
  SetEnvironmentVariableW(L"KITE_DESKTOP_UPDATE_TRIAL", nullptr);
  if (healthy) return BootResult::ready;
  if (!trial.stop()) return BootResult::unknown;
  return trial.cleanExit ? BootResult::closed : BootResult::failed;
}

int runMaintenance(bool uninstall, bool quiet, bool fixtureRun) {
  const auto self = executablePath();
  const auto current = [&] {
    const auto record = readDesktopRegistration();
    require(record && _wcsicmp(record->host.c_str(), self.c_str()) == 0,
            L"找不到此 Kite 安装对应的 Windows 记录。");
    return *record;
  };
  if (!uninstall) {
    auto record = current();
    if (readBootFallback(record, expectedCandidate)) {
      // A crash after installation but before the next normal launch must
      // leave a usable fallback even if the new launcher cannot be loaded.
      const IntegrationLock lock;
      record = current();
      const auto fallback = readBootFallback(record, expectedCandidate);
      if (fallback) {
        SetupProgress progress(false, L"启动 Kite", L"");
        const auto result = tryDesktop(record.prefix, progress);
        if (result == BootResult::ready) {
          if (finishBootCheck()) releaseRecovery(record.location);
          return 0;
        }
        // A second instance forwarding activation or a deliberate close is
        // not evidence of a broken release. Keep the check for the next start.
        if (result == BootResult::closed) return 0;
        require(result == BootResult::failed, L"无法确认新版启动状态，请重新打开 Kite。");
        verifyUpdateSource(fallback->previous, fallback->source);
        switchDesktopData(record.prefix, record.prefix + L"\\releases\\" + expectedCandidate,
                          fallback->source, progress, true);
        require(restoreBootSlot(*fallback),
                L"无法恢复原版本的启动记录。");
        releaseRecovery(record.location);
        const auto failure = openDesktop(fallback->previous.prefix);
        require(failure.empty(), failure.c_str());
        MessageBoxW(nullptr, L"新版未能正常启动，已恢复原版本。", title, MB_OK | MB_ICONWARNING);
        return 0;
      }
    }
    // A shutdown between sidecar publication and slot selection can leave a
    // duplicate behind. Recheck under the setup mutex before retiring it.
    if (GetFileAttributesW(recoveryPath(record.location).c_str()) != INVALID_FILE_ATTRIBUTES) {
      const IntegrationLock lock;
      record = current();
      if (!pendingBootCheck(record)) releaseRecovery(record.location);
    }
    const auto failure = openDesktop(record.prefix);
    require(failure.empty(), failure.c_str());
    return 0;
  }
  const IntegrationLock lock;
  const auto record = current();
  SetupProgress progress(!quiet, L"卸载 Kite", L"卸载范围：当前 Windows 用户");
  if (!quiet && !fixtureRun && !progress.choose(L"卸载 Kite",
                                                 L"卸载程序将移除 Kite 及其快捷方式。会话、设置和工作区文件将保留。\n\n单击「卸载」继续。",
                                                 L"卸载", L"取消"))
    return ERROR_CANCELLED;
  for (;;) {
    try {
      progress.step(1, L"检查应用");
      uninstallFiles(record.prefix, progress);
      break;
    } catch (const UninstallFilesInUse&) {
      const auto message = filesInUseHint(record.prefix);
      if (quiet) throw message;
      if (!progress.choose(L"应用文件仍在使用", message.c_str(), L"重试", L"取消"))
        return ERROR_CANCELLED;
    }
  }
  progress.step(3, L"完成卸载");
  progress.stage(L"正在移除快捷方式和已安装应用条目", {95, 95});
  progress.pump();
  releaseRecovery(record.location);
  const bool shortcuts = removeDesktopShortcuts(record);
  require(unregisterDesktop(record), L"应用文件已移除。Windows 应用登记清理未完成。");
  progress.stage(L"正在安排清理卸载程序", {98, 98});
  progress.pump();
  require(retireRunningHost(self, record.prefix), L"应用已卸载。启动文件清理未完成。");
  if (!quiet) {
    std::wstring message = L"Kite 已卸载。会话、设置和工作区文件已保留。";
    if (!shortcuts) message += L"\n部分快捷方式未能移除。";
    message += L"\n\n单击「完成」关闭向导。";
    progress.choose(L"完成 Kite\n卸载向导", message.c_str(), L"完成", nullptr);
  }
  return shortcuts ? 0 : 2;
}

// The updater is launched only after Main has drained Service and saved drafts.
// Wait for the image and its use locks to disappear before touching the installation.
void waitForDesktop(const wchar_t* pidText) {
  wchar_t* end = nullptr;
  const auto pid = wcstoul(pidText, &end, 10);
  require(pid && end && !*end && pid != MAXDWORD && pid != GetCurrentProcessId(),
          L"无法识别正在退出的 Kite 进程。");
  const Handle process(OpenProcess(SYNCHRONIZE, FALSE, pid));
  if (!process) {
    require(GetLastError() == ERROR_INVALID_PARAMETER, L"无法确认 Kite 已退出。");
    return;
  }
  require(WaitForSingleObject(process.value, 60000) == WAIT_OBJECT_0,
          L"Kite 尚未退出。请稍后重新启动 Kite 并重试更新。");
}

std::wstring activeDesktopSource(const DesktopRegistration& installed) {
  const auto active = installed.prefix + L"\\active";
  const auto file = pin(active);
  require(static_cast<bool>(file), L"无法读取当前安装版本。");
  verifyPhysicalPath(active, file.value, false);
  char id[65]{};
  DWORD count = 0;
  require(ReadFile(file.value, id, sizeof(id), &count, nullptr) && count == sizeof(id) &&
            id[64] == '\n' && std::all_of(id, id + 64, [](char c) {
              return (c >= 'a' && c <= 'f') || (c >= '0' && c <= '9');
            }), L"当前安装版本无效。");
  const auto current = installed.prefix + L"\\releases\\" + std::wstring(id, id + 64);
  return current;
}
void verifyUpdateSource(const DesktopRegistration& installed, const std::wstring& source) {
  require(_wcsicmp(activeDesktopSource(installed).c_str(), source.c_str()) == 0,
          L"当前安装版本已变化，请重新打开 Kite 后检查更新。");
}

int runSetup(std::wstring location, bool quiet, bool requestedShortcut, bool fixtureRun,
             const std::wstring& updateSource) {
  IntegrationLock lock;
  const auto previous = readDesktopRegistration();
  // The other slot is the last known good installation until a cold start succeeds.
  const bool returning = previous && pendingBootCheck(*previous);
  if (returning) {
    const auto active = activeDesktopSource(*previous);
    const auto fallback = readBootFallback(*previous, active.substr(active.rfind(L'\\') + 1).c_str());
    require(updateSource.empty() && fallback &&
            fallback->source == fallback->previous.prefix + L"\\releases\\" + expectedCandidate,
            L"请先打开 Kite 完成上次更新验证，或重新安装保留的原版本。");
    verifyUpdateSource(fallback->previous, fallback->source);
  }
  const auto discovered = discoverDesktopLocation();
  const bool upgrade = !discovered.empty();
  const bool automatic = !updateSource.empty();
  if (automatic) {
    require(upgrade && previous && _wcsicmp(previous->location.c_str(), discovered.c_str()) == 0,
            L"找不到启动更新的 Kite 安装目录。");
    verifyUpdateSource(*previous, updateSource);
  }
  if (!location.empty()) {
    location = installationLocation(std::move(location));
    if (upgrade && _wcsicmp(location.c_str(), discovered.c_str()) != 0)
      throw std::wstring(L"已安装 Kite。请在原目录更新，或先卸载后选择新目录。");
  }
  if (location.empty()) location = upgrade ? discovered : defaultDesktopLocation();
  SetupSelection selection{
    installationLocation(location),
    upgrade ? previous && previous->desktopShortcut : requestedShortcut || !quiet,
  };
  for (bool chooseLocationAgain = false;; chooseLocationAgain = true) {
    if (!quiet && !fixtureRun && !upgrade && !showInstallWizard(selection, chooseLocationAgain))
      return ERROR_CANCELLED;
    SetupProgress progress(!quiet, upgrade ? L"更新 Kite" : L"安装 Kite",
                           upgrade ? L"更新范围：当前 Windows 用户" : L"安装范围：当前 Windows 用户");
    if (!automatic && !quiet && !fixtureRun && upgrade && !progress.choose(L"更新 Kite",
        L"安装程序将在下方的目录中更新 Kite。会话和设置将保留。\n\n单击「更新」继续。",
        L"更新", L"取消", selection.location.c_str()))
      return ERROR_CANCELLED;
    progress.step(1, upgrade ? L"准备更新" : L"准备安装");
    const auto failInstall = [&](std::wstring message) {
      const auto log = saveInstallLog(selection.location, progress, message, upgrade);
      if (log.empty()) message += L"\n\n无法保存安装日志。";
      reportFailure(log.empty() ? message : message + L"\n安装日志：" + log);
      if (!quiet)
        progress.choose(upgrade ? L"更新 Kite 失败" : L"安装 Kite 失败", message.c_str(),
                        L"完成", nullptr, nullptr, false, log.empty() ? nullptr : log.c_str());
      return 1;
    };
    Installed installed;
    try {
      if (!rootDesktopHostAvailable(desktopHostPath(selection.location),
            previous, resource(104)))
        throw LocationUnavailable{L"目录中已有同名文件或无法访问此位置。"};
      for (;;) {
        try {
          installed = install(selection.location, progress,
            previous && _wcsicmp(previous->location.c_str(), selection.location.c_str()) == 0
              ? previous->prefix : L"", automatic, returning);
          break;
        } catch (const SetupFilesInUse& error) {
          if (quiet) return failInstall(error.detail);
          const auto log = saveInstallLog(selection.location, progress, error.detail, upgrade);
          if (!progress.choose(L"应用文件仍在使用", error.detail.c_str(), L"重试", L"取消",
                               nullptr, false, log.empty() ? nullptr : log.c_str()))
            return ERROR_CANCELLED;
        } catch (const SetupScratchInUse&) {
          constexpr auto message = L"安装暂存文件仍被占用。请关闭正在访问安装目录的程序，"
            L"稍等片刻后重试。";
          if (quiet) throw std::wstring(message);
          if (!progress.choose(L"安装暂存文件仍被占用",
              L"请关闭正在访问安装目录的程序，稍等片刻后单击「重试」。",
              L"重试", L"取消"))
            return ERROR_CANCELLED;
        }
      }
    } catch (const SetupInstallFailed& error) {
      return failInstall(error.detail);
    } catch (const LocationUnavailable& error) {
      const std::wstring message = L"无法使用所选安装目录。\n\n" + error.detail + L"\n\n" +
        (upgrade ? L"请检查原安装目录的访问权限和文件占用，然后重新运行安装程序。"
                 : L"请选择当前 Windows 用户可写的本地目录。");
      if (quiet || upgrade || fixtureRun) return failInstall(message);
      const auto log = saveInstallLog(selection.location, progress, message, upgrade);
      const auto detail = log.empty() ? message : message + L"\n\n安装日志：" + log;
      MessageBoxW(progress.owner(), detail.c_str(), title, MB_OK | MB_ICONWARNING);
      continue;
    } catch (const std::wstring& message) {
      return failInstall(message);
    }
    checkpoint(L"staged");
    progress.step(3, upgrade ? L"完成更新" : L"完成安装");
    const bool switching = upgrade && previous &&
      _wcsicmp(previous->location.c_str(), selection.location.c_str()) == 0 &&
      _wcsicmp(previous->prefix.c_str(), installed.prefix.c_str()) != 0 &&
      _wcsicmp(previous->prefix.c_str(), selection.location.c_str()) != 0;
    const auto source = switching ? activeDesktopSource(*previous) : std::wstring();
    const auto target = installed.prefix + L"\\releases\\" + expectedCandidate;
    if (switching) {
      progress.stage(L"正在检查数据兼容性", {93, 95});
      try {
        if (automatic) verifyUpdateSource(*previous, updateSource);
        switchDesktopData(installed.prefix, source, target, progress);
        checkpoint(L"data-ready");
      } catch (const std::wstring& message) {
        return failInstall(message);
      }
    }
    progress.stage(L"正在注册应用并配置快捷方式", {95, 95});
    progress.pump();
    DesktopRegistration record;
    try {
      record = publishDesktop(selection, installed, previous, source);
      if (automatic) {
        progress.stage(L"正在确认新版 Kite 能正常启动", {95, 96});
        const auto result = tryDesktop(installed.prefix, progress);
        if (result != BootResult::ready) {
          if (result != BootResult::failed) return failInstall(L"未能确认启动状态，请重新打开 Kite。");
          const auto fallback = readBootFallback(record, expectedCandidate);
          require(fallback.has_value(), L"无法核对回退版本。请重新打开 Kite。");
          verifyUpdateSource(fallback->previous, fallback->source);
          switchDesktopData(record.prefix, target, fallback->source, progress, true);
          require(restoreBootSlot(*fallback), L"无法恢复原版本的启动记录。");
          releaseRecovery(record.location);
          return failInstall(std::wstring(L"新版未能完成启动，已恢复原版本。") + openDesktop(fallback->previous.prefix));
        }
        checkpoint(L"healthy");
      }
    } catch (const std::wstring& message) {
      return failInstall(message);
    }
    const bool shortcuts = applyDesktopShortcuts(record, upgrade);
    const bool previousHostCleaned = !shortcuts || !previous || previous->host == record.host ||
      deleteSupportHost(previous->host, previous->prefix);
    const bool finished = installed.cleaned && shortcuts && previousHostCleaned;
    if (automatic) {
      if (!finished)
        MessageBoxW(progress.owner(), L"Kite 已更新并重新启动，但快捷方式或临时文件未能全部处理。",
                    title, MB_OK | MB_ICONWARNING);
    } else if (!quiet) {
      std::wstring message = upgrade ? L"Kite 已更新。" : L"Kite 已安装到此计算机。";
      if (!shortcuts) message += L"\n快捷方式设置未完成。可从安装目录运行 Kite.exe。";
      if (!installed.cleaned) message += L"\n部分临时安装文件未能清理。";
      if (!previousHostCleaned) message += L"\n旧版启动程序未能清理。";
      message += L"\n\n单击「完成」关闭向导。";
      if (progress.choose(upgrade ? L"完成 Kite\n更新向导" : L"完成 Kite\n安装向导",
                          message.c_str(), L"完成", nullptr, nullptr, true)) {
        lock.release();
        const auto failure = switching ? (startHidden(record.host, L"", record.location)
          ? std::wstring() : std::wstring(L"请重新打开 Kite。")) : openDesktop(installed.prefix);
        if (!failure.empty())
          MessageBoxW(progress.owner(), failure.c_str(), L"Kite 无法启动", MB_OK | MB_ICONERROR);
      }
    }
    return finished ? 0 : 2;
  }
}

void reportFailure(const std::wstring& message) {
  OutputDebugStringW(message.c_str());
  const auto error = GetStdHandle(STD_ERROR_HANDLE);
  if (!error || error == INVALID_HANDLE_VALUE) return;
  const int size = WideCharToMultiByte(CP_UTF8, 0, message.c_str(), -1, nullptr, 0, nullptr, nullptr);
  if (size <= 1) return;
  std::vector<char> utf8(size);
  WideCharToMultiByte(CP_UTF8, 0, message.c_str(), -1, utf8.data(), size, nullptr, nullptr);
  utf8.back() = '\n';
  DWORD written = 0;
  WriteFile(error, utf8.data(), static_cast<DWORD>(utf8.size()), &written, nullptr);
}

} // namespace

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
  SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);
  const bool com = SUCCEEDED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED));
  bool quiet = false;
  bool uninstall = false;
  int status = 1;
  try {
    int argc = 0;
    const std::unique_ptr<wchar_t*, decltype(&LocalFree)> argv(CommandLineToArgvW(GetCommandLineW(), &argc), LocalFree);
    require(argv != nullptr, L"无法读取安装选项。");
    std::wstring location;
    bool desktopShortcut = false;
    bool fixtureRun = false;
    std::wstring updateSource;
    if (argc == 5 && wcscmp(argv.get()[1], L"--update-and-restart") == 0) {
      require(!FindResourceW(nullptr, MAKEINTRESOURCEW(105), RT_RCDATA) &&
                wcscmp(argv.get()[3], productVersion) == 0 && *argv.get()[4],
              L"更新包版本与已确认的版本不符。");
      updateSource = argv.get()[4];
      waitForDesktop(argv.get()[2]);
    }
    for (int i = 1; updateSource.empty() && i < argc; ++i) {
      if (wcscmp(argv.get()[i], L"--quiet") == 0 && !quiet) quiet = true;
      else if (wcscmp(argv.get()[i], L"--uninstall") == 0 && !uninstall) uninstall = true;
      else if (wcscmp(argv.get()[i], L"--desktop-shortcut") == 0 && !desktopShortcut) desktopShortcut = true;
#ifdef KITE_SETUP_FIXTURE
      else if (wcscmp(argv.get()[i], L"--fixture-run") == 0 && !fixtureRun) fixtureRun = true;
#endif
      else if (wcscmp(argv.get()[i], L"--prefix") == 0 && location.empty() && i + 1 < argc)
        location = argv.get()[++i];
      else throw std::wstring(L"无法识别安装选项。");
    }
    if (FindResourceW(nullptr, MAKEINTRESOURCEW(105), RT_RCDATA)) {
      require(location.empty() && !desktopShortcut && (!quiet || uninstall), L"无法识别桌面启动选项。");
      require(!fixtureRun || (!quiet && uninstall), L"验证模式需要可见的卸载窗口。");
      status = runMaintenance(uninstall, quiet, fixtureRun);
    } else {
      require(!uninstall, L"请从 Windows 的「已安装的应用」卸载 Kite。");
      require(!fixtureRun || (!quiet && !location.empty()), L"验证模式需要明确的安装目录。");
      status = runSetup(location, quiet, desktopShortcut, fixtureRun, updateSource);
    }
  } catch (const std::wstring& message) {
    if (!quiet) MessageBoxW(nullptr, message.c_str(), uninstall ? L"卸载 Kite" : title,
                          MB_OK | MB_ICONERROR);
    reportFailure(message);
  } catch (...) {
    if (!quiet) MessageBoxW(nullptr, L"操作遇到意外错误。", uninstall ? L"卸载 Kite" : title,
                          MB_OK | MB_ICONERROR);
  }
  if (com) CoUninitialize();
  return status;
}
