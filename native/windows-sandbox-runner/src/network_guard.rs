//! The client never submits a program, path, SID or network destination.
//! A lease can only add restrictions to a fresh offline AppContainer.
use std::{
    fs::{File, OpenOptions},
    io::Read,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    time::{Duration, Instant},
};
use windows::{
    core::w,
    Win32::{
        Foundation::{ERROR_PIPE_BUSY, HANDLE},
        Storage::FileSystem::{SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT},
        System::{Pipes::*, Services::*},
    },
};
pub const NAME: windows::core::PCWSTR = w!("KiteSandboxGuard");
pub const PIPE: windows::core::PCWSTR = w!(r"\\.\pipe\KiteSandboxGuard");
pub fn service_pid() -> Option<u32> {
    unsafe {
        let scm = OpenSCManagerW(None, None, SC_MANAGER_CONNECT).ok()?;
        let service = OpenServiceW(scm, NAME, SERVICE_QUERY_STATUS);
        let _ = CloseServiceHandle(scm);
        let service = service.ok()?;
        let mut status = SERVICE_STATUS_PROCESS::default();
        let mut needed = 0;
        let buf = std::slice::from_raw_parts_mut(
            (&mut status as *mut SERVICE_STATUS_PROCESS).cast(),
            std::mem::size_of_val(&status),
        );
        let ok =
            QueryServiceStatusEx(service, SC_STATUS_PROCESS_INFO, Some(buf), &mut needed).is_ok();
        let _ = CloseServiceHandle(service);
        (ok && status.dwCurrentState == SERVICE_RUNNING && status.dwProcessId > 0)
            .then_some(status.dwProcessId)
    }
}
pub struct Lease {
    pub invocation: String,
    file: File,
    pid: u32,
}
pub fn acquire() -> Option<Lease> {
    let expected = service_pid()?;
    let start = Instant::now();
    let mut file = loop {
        match OpenOptions::new()
            .read(true)
            .security_qos_flags((SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION).0)
            .open(r"\\.\pipe\KiteSandboxGuard")
        {
            Ok(file) => break file,
            Err(error)
                if error.raw_os_error() == Some(ERROR_PIPE_BUSY.0 as i32)
                    && start.elapsed() < Duration::from_millis(500) =>
            {
                unsafe { WaitNamedPipeW(PIPE, 50).ok().ok()? };
            }
            Err(_) => return None,
        }
    };
    let handle = HANDLE(file.as_raw_handle());
    let mut pid = 0;
    unsafe { GetNamedPipeServerProcessId(handle, &mut pid).ok()? };
    if pid != expected || service_pid() != Some(pid) {
        return None;
    }
    let mut bytes = [0; 16];
    loop {
        let mut available = 0;
        unsafe { PeekNamedPipe(handle, None, 0, None, Some(&mut available), None).ok()? };
        if available == 16 {
            break;
        }
        if start.elapsed() > Duration::from_millis(500) {
            return None;
        }
        std::thread::sleep(Duration::from_millis(3));
    }
    file.read_exact(&mut bytes).ok()?;
    Some(Lease {
        invocation: format!("kitecode.{:032x}", u128::from_le_bytes(bytes)),
        file,
        pid,
    })
}

use windows::Win32::System::Registry::*;
const KEY: windows::core::PCWSTR = w!("Software\\Kite\\SandboxGuard");
pub const HIDDEN: u32 = 1;
pub const ENABLED: u32 = 2;
pub fn choice() -> u32 {
    let mut value = 0u32;
    let mut size = 4;
    unsafe {
        if RegGetValueW(
            HKEY_CURRENT_USER,
            KEY,
            w!("Choice"),
            RRF_RT_REG_DWORD,
            None,
            Some((&mut value as *mut u32).cast()),
            Some(&mut size),
        )
        .is_ok()
            && size == 4
        {
            value
        } else {
            0
        }
    }
}
pub fn remember(value: u32) -> bool {
    unsafe {
        let mut key = HKEY::default();
        if RegCreateKeyExW(
            HKEY_CURRENT_USER,
            KEY,
            0,
            None,
            REG_OPTION_NON_VOLATILE,
            KEY_SET_VALUE,
            None,
            &mut key,
            None,
        )
        .is_err()
        {
            return false;
        }
        let result = RegSetKeyValueW(
            key,
            None,
            w!("Choice"),
            REG_DWORD.0,
            Some((&value as *const u32).cast()),
            4,
        );
        let _ = RegCloseKey(key);
        result.is_ok()
    }
}
impl Lease {
    pub fn live(&self) -> bool {
        let handle = HANDLE(self.file.as_raw_handle());
        service_pid() == Some(self.pid)
            && unsafe { PeekNamedPipe(handle, None, 0, None, None, None) }.is_ok()
    }
}
// Keep a dedicated, unused identity for liveness only. Recheck the current user,
// SCM process and the open channel every time. Never pass this identity to a Job.
pub fn status() -> u32 {
    static HEALTH: std::sync::Mutex<Option<Lease>> = std::sync::Mutex::new(None);
    let Ok(mut health) = HEALTH.lock() else {
        return HIDDEN;
    };
    let selection = choice();
    if selection != ENABLED {
        *health = None;
        return if selection == 0 { 0 } else { HIDDEN };
    }
    if health.as_ref().is_some_and(Lease::live) {
        return ENABLED;
    }
    *health = acquire();
    if health.is_some() {
        ENABLED
    } else {
        HIDDEN
    }
}

pub fn target() -> Option<std::path::PathBuf> {
    use std::path::PathBuf;
    use windows::Win32::{System::Com::CoTaskMemFree, UI::Shell::*};
    unsafe {
        let ptr = SHGetKnownFolderPath(&FOLDERID_ProgramFilesX64, KF_FLAG_DEFAULT, None).ok()?;
        let path = ptr.to_string();
        CoTaskMemFree(Some(ptr.0.cast()));
        Some(PathBuf::from(path.ok()?).join("KiteSandboxGuard.exe"))
    }
}
