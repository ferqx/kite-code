#pragma once

// Included inside the setup translation unit. The trial job owns only the new
// launch tree. An interrupted setup must not leave it holding the profile.
struct UpdateTrial {
  Handle job{CreateJobObjectW(nullptr, nullptr)};
  Handle reader{nullptr};
  std::string token;
  bool cleanExit = false;

  bool prepare() {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!job || !SetInformationJobObject(job.value, JobObjectExtendedLimitInformation,
        &limits, sizeof(limits))) return false;
    unsigned char nonce[16]{};
    if (BCryptGenRandom(nullptr, nonce, sizeof(nonce), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0)
      return false;
    for (const auto byte : nonce) {
      token += "0123456789abcdef"[byte >> 4];
      token += "0123456789abcdef"[byte & 15];
    }
    const std::string name = "\\\\.\\pipe\\kite-update-" + token;
    reader.value = CreateNamedPipeA(name.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
      PIPE_TYPE_BYTE | PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS, 1, 1024, 1024, 0, nullptr);
    if (!reader) return false;
    return SetEnvironmentVariableA("KITE_DESKTOP_UPDATE_TRIAL", token.c_str()) != FALSE;
  }

  bool wait(HANDLE child, HANDLE thread, SetupProgress& progress) {
    if (!AssignProcessToJobObject(job.value, child)) {
      TerminateProcess(child, 1); // Still suspended, no application code ran.
      WaitForSingleObject(child, INFINITE);
      return false;
    }
    if (ResumeThread(thread) == DWORD(-1)) return false;
    checkpoint(L"trial");
#ifdef KITE_SETUP_FIXTURE
    if (fixtureFault(L"startup-failed")) {
      TerminateJobObject(job.value, 77);
      return false;
    }
#endif
    const auto until = GetTickCount64() + 90000;
    const std::string receipt = "KITE_UPDATE_READY " + token + "\n";
    std::string output;
    bool connected = false;
    ULONGLONG ready = 0;
    while (GetTickCount64() < until) {
      progress.pump();
      const auto state = WaitForSingleObject(child, 50);
      if (state != WAIT_TIMEOUT) {
        DWORD code = 1;
        cleanExit = state == WAIT_OBJECT_0 && GetExitCodeProcess(child, &code) && code == 0;
        return false;
      }
      if (!connected) {
        if (!ConnectNamedPipe(reader.value, nullptr)) {
          const DWORD error = GetLastError();
          if (error == ERROR_PIPE_LISTENING) continue;
          if (error != ERROR_PIPE_CONNECTED) return false;
        }
        ULONG pid = 0;
        if (!GetNamedPipeClientProcessId(reader.value, &pid)) return false;
        const Handle main(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid));
        BOOL member = FALSE;
        if (!main || !IsProcessInJob(main.value, job.value, &member) || !member) return false;
        connected = true;
      }
      DWORD available = 0;
      if (!PeekNamedPipe(reader.value, nullptr, 0, nullptr, &available, nullptr)) return false;
      if (available) {
        char data[1024];
        DWORD count = 0;
        if (!ReadFile(reader.value, data, (std::min)(available, DWORD(sizeof(data))), &count, nullptr))
          return false;
        output.append(data, count);
        if (!ready && output.find(receipt) != std::string::npos) ready = GetTickCount64();
        if (output.size() > receipt.size()) output.erase(0, output.size() - receipt.size());
      }
      if (ready && GetTickCount64() - ready >= 2000) {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION keepAlive{};
        return SetInformationJobObject(job.value, JobObjectExtendedLimitInformation,
                                       &keepAlive, sizeof(keepAlive)) != FALSE;
      }
    }
    return false;
  }

  bool stop() {
    if (!job || !TerminateJobObject(job.value, 1)) return false;
    for (int i = 0; i < 200; ++i) {
      JOBOBJECT_BASIC_ACCOUNTING_INFORMATION info{};
      if (!QueryInformationJobObject(job.value, JobObjectBasicAccountingInformation,
                                     &info, sizeof(info), nullptr)) return false;
      if (info.ActiveProcesses == 0) return true;
      Sleep(50);
    }
    return false;
  }
};
