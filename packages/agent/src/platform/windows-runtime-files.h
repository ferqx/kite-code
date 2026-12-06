#pragma once

#include <windows.h>
#include <initializer_list>
#include <string_view>

// Match the Windows startup Verifier's runtime resolution guard.
inline bool windowsRuntimeLoadName(std::wstring_view name) {
  const auto equal = [](std::wstring_view left, std::wstring_view right) {
    return CompareStringOrdinal(left.data(), static_cast<int>(left.size()),
      right.data(), static_cast<int>(right.size()), TRUE) == CSTR_EQUAL;
  };
  if (equal(name, L"app") || equal(name, L"node_modules") || equal(name, L"package.json"))
    return true;
  const auto dot = name.find_last_of(L'.');
  if (dot == name.npos) return false;
  const auto extension = name.substr(dot);
  for (const std::wstring_view loadable : {L".dll", L".exe", L".node", L".cpl", L".drv", L".asar", L".pak"})
    if (equal(extension, loadable)) return true;
  return false;
}
