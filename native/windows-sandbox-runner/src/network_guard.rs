//! The client never submits a program, path, SID or network destination.
//! A lease can only add restrictions to a fresh offline AppContainer.
use std::{
    fs::{File, OpenOptions},
    io::Read,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    sync::atomic::{AtomicU32, Ordering},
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
const INVALID_CHOICE: u32 = 3;
// Existing Windows installs may not have written a user JSONC preference yet.
fn legacy_choice() -> u32 {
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

// Manual edits take effect at startup. Only an explicit desktop decision
// updates this process's choice while it is running.
fn configured_choice(text: &str) -> Result<Option<u32>, ()> {
    #[derive(serde::Deserialize)]
    struct Settings {
        #[serde(default, deserialize_with = "read_switch")]
        sandbox: Option<bool>,
    }
    fn read_switch<'de, D: serde::Deserializer<'de>>(de: D) -> Result<Option<bool>, D::Error> {
        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Switch {
            enabled: bool,
        }
        <Switch as serde::Deserialize>::deserialize(de).map(|value| Some(value.enabled))
    }
    let options = jsonc_parser::ParseOptions {
        allow_comments: true,
        allow_trailing_commas: true,
        allow_loose_object_property_names: false,
        allow_missing_commas: false,
        allow_single_quoted_strings: false,
        allow_hexadecimal_numbers: false,
        allow_unary_plus_numbers: false,
        allow_bare_decimal_point_numbers: false,
        allow_non_finite_numbers: false,
        allow_extended_string_escapes: false,
    };
    let user: Settings =
        jsonc_parser::parse_to_serde_value(text.trim_start_matches('\u{feff}'), &options)
            .map_err(|_| ())?;
    Ok(user
        .sandbox
        .map(|enabled| if enabled { ENABLED } else { HIDDEN }))
}

fn read_choice() -> Result<Option<u32>, ()> {
    const LIMIT: u64 = 1024 * 1024;
    let home = std::env::home_dir()
        .filter(|path| path.is_absolute())
        .ok_or(())?;
    let path = home.join(".kite-code").join("kite-code.jsonc");
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(()),
    };
    let info = file.metadata().map_err(|_| ())?;
    if !info.is_file() || info.len() > LIMIT {
        return Err(());
    }
    let mut text = String::new();
    file.take(LIMIT + 1)
        .read_to_string(&mut text)
        .map_err(|_| ())?;
    if text.len() as u64 > LIMIT {
        return Err(());
    }
    configured_choice(&text)
}

fn selection() -> &'static AtomicU32 {
    static CHOICE: std::sync::OnceLock<AtomicU32> = std::sync::OnceLock::new();
    CHOICE.get_or_init(|| {
        AtomicU32::new(match read_choice() {
            Ok(Some(value)) => value,
            Ok(None) => legacy_choice(),
            Err(()) => INVALID_CHOICE,
        })
    })
}

pub fn choice() -> u32 {
    selection().load(Ordering::Acquire)
}

// The UI hides both a declined setup and an unreadable preference. Only the
// former (or an unset preference) permits ordinary host execution.
pub fn sandbox_enabled() -> Option<bool> {
    match choice() {
        0 | HIDDEN => Some(false),
        ENABLED => Some(true),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_boolean_user_switch_can_enable_the_sandbox() {
        assert_eq!(configured_choice(r#"{"providers":{}}"#), Ok(None));
        assert_eq!(
            configured_choice(r#"{/*test*/"sandbox":{"enabled":false,},}"#),
            Ok(Some(HIDDEN))
        );
        assert_eq!(
            configured_choice(r#"{"sandbox":{"enabled":true}}"#),
            Ok(Some(ENABLED))
        );
        for broken in [
            r#"{"sandbox":null}"#,
            r#"{"sandbox":{"enabled":"true"}}"#,
            r#"{"sandbox":{"enabled":true,"enabled":false}}"#,
            r#"{"sandbox":{"enabled":true,"other":1}}"#,
            r#"{sandbox: {enabled: true}}"#,
            r#"{"sandbox":{"enabled": true}"#,
        ] {
            assert!(configured_choice(broken).is_err(), "{broken}");
        }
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
    check_service(None)
}

pub fn check_service(decision: Option<bool>) -> u32 {
    static HEALTH: std::sync::Mutex<Option<Lease>> = std::sync::Mutex::new(None);
    let Ok(mut health) = HEALTH.lock() else {
        return HIDDEN;
    };
    if decision == Some(false) {
        selection().store(HIDDEN, Ordering::Release);
        *health = None;
        return HIDDEN;
    }
    let current = choice();
    if decision.is_none() && current != ENABLED {
        *health = None;
        return if current == 0 { 0 } else { HIDDEN };
    }
    if !health.as_ref().is_some_and(Lease::live) {
        *health = acquire();
    }
    if health.is_none() {
        return HIDDEN;
    }
    if decision == Some(true) {
        if !matches!(read_choice(), Ok(Some(ENABLED))) {
            return HIDDEN;
        }
        selection().store(ENABLED, Ordering::Release);
    }
    ENABLED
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
