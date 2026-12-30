#pragma once

// The active app and its modules can be damaged. Before switching slots, save
// independent copies of the two verified bootstrap entries on the install volume.
// This file is never executed in place. Only the native host selects its digest.
std::wstring recoveryPath(const std::wstring& location) {
  return location + L"\\resources\\KiteRecovery-" + recoveryHash + L".bin";
}

DWORD recoverySize() {
  uint64_t size = 0;
  for (const auto& file : runtimeFiles) size += file.size;
  require(size && size < MAXDWORD, L"更新运行时大小无效。");
  return static_cast<DWORD>(size);
}

void stageRecovery(const std::wstring& location, const std::wstring& prefix, Stage& support) {
  const auto path = recoveryPath(location);
  std::vector<unsigned char> bytes;
  if (GetFileAttributesW(path.c_str()) == INVALID_FILE_ATTRIBUTES) {
    require(GetLastError() == ERROR_FILE_NOT_FOUND, L"无法访问恢复文件。");
    const auto root = prefix + L"\\releases\\" + expectedCandidate;
    bytes.reserve(recoverySize());
    std::vector<unsigned char> part;
    for (const auto& file : runtimeFiles) {
      const auto source = root + L"\\" + file.source;
      readVerifiedFile(source, pin(source), file.size, file.hash, part);
      bytes.insert(bytes.end(), part.begin(), part.end());
    }
    const auto temporary = support.path + L"\\recovery.bin";
    writeFile(temporary, {bytes.data(), recoverySize()});
    require(MoveFileExW(temporary.c_str(), path.c_str(), MOVEFILE_WRITE_THROUGH),
            L"无法保存独立恢复文件。");
  }
  readVerifiedFile(path, pin(path), recoverySize(), recoveryHash, bytes);
}

void loadRecovery(const std::wstring& location, Stage& stage) {
  const auto path = recoveryPath(location);
  std::vector<unsigned char> bytes;
  readVerifiedFile(path, pin(path), recoverySize(), recoveryHash, bytes);
  stage.createRuntimeDirectories();
  size_t offset = 0;
  for (const auto& file : runtimeFiles) {
    const Bytes part{bytes.data() + offset, file.size};
    require(matchesHash(part, file.hash), L"恢复运行时校验失败。");
    writeFile(stage.path + L"\\" + file.path, part);
    offset += file.size;
  }
}

// A sharing conflict or an unrecognised file must not undo a successful boot.
// Delete by the same verified handle, never by a newly resolved pathname.
void releaseRecovery(const std::wstring& location) noexcept {
  try {
    const auto path = recoveryPath(location);
    const Handle file(CreateFileW(path.c_str(), GENERIC_READ | DELETE, FILE_SHARE_READ, nullptr,
        OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    if (!file) return;
    std::vector<unsigned char> bytes;
    readVerifiedFile(path, file, recoverySize(), recoveryHash, bytes);
    FILE_DISPOSITION_INFO disposition{TRUE};
    SetFileInformationByHandle(file.value, FileDispositionInfo, &disposition, sizeof(disposition));
  } catch (...) {}
}
