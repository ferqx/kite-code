//! Fixed operations only. Neither the SCM image path nor its arguments come from the caller.
use kite_windows_runner::network_guard::{
    acquire, remember, service_pid, status, ENABLED, HIDDEN, NAME,
};
use std::{
    fs::{self, File, OpenOptions},
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    thread::sleep,
    time::Duration,
};
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::*,
        System::{Com::CoTaskMemFree, Services::*, Threading::*},
        UI::{Shell::*, WindowsAndMessaging::*},
    },
};
struct Service(SC_HANDLE);
impl Drop for Service {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseServiceHandle(self.0);
        }
    }
}
fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}
fn target() -> Option<PathBuf> {
    unsafe {
        let ptr = SHGetKnownFolderPath(&FOLDERID_ProgramFilesX64, KF_FLAG_DEFAULT, None).ok()?;
        let path = ptr.to_string();
        CoTaskMemFree(Some(ptr.0.cast()));
        Some(PathBuf::from(path.ok()?).join("KiteSandboxGuard.exe"))
    }
}
fn ready() -> bool {
    acquire().is_some()
}
fn wait_ready() -> bool {
    (0..80).any(|_| {
        sleep(Duration::from_millis(100));
        ready()
    })
}
fn change(remove: bool) -> Option<()> {
    let path = target()?;
    let image = wide(Path::new(&format!(
        "\"{}\" --guard-service",
        path.to_str()?
    )));
    unsafe {
        let scm = Service(
            OpenSCManagerW(None, None, SC_MANAGER_CONNECT | SC_MANAGER_CREATE_SERVICE).ok()?,
        );
        match OpenServiceW(
            scm.0,
            NAME,
            SERVICE_QUERY_CONFIG | SERVICE_QUERY_STATUS | SERVICE_START | SERVICE_STOP | 0x10000,
        ) {
            Ok(h) => {
                let svc = Service(h);
                let mut buf = [0usize; 1024];
                let mut size = 0;
                let config = buf.as_mut_ptr().cast::<QUERY_SERVICE_CONFIGW>();
                QueryServiceConfigW(
                    svc.0,
                    Some(config),
                    std::mem::size_of_val(&buf) as u32,
                    &mut size,
                )
                .ok()?;
                if (*config).lpBinaryPathName.as_wide() != &image[..image.len() - 1] {
                    return None;
                }
                if !remove {
                    if service_pid().is_none() {
                        StartServiceW(svc.0, None).ok()?;
                    }
                    return wait_ready().then_some(());
                }
                let mut status = SERVICE_STATUS::default();
                QueryServiceStatus(svc.0, &mut status).ok()?;
                if status.dwCurrentState != SERVICE_STOPPED {
                    ControlService(svc.0, SERVICE_CONTROL_STOP, &mut status).ok()?;
                    for _ in 0..80 {
                        sleep(Duration::from_millis(100));
                        QueryServiceStatus(svc.0, &mut status).ok()?;
                        if status.dwCurrentState == SERVICE_STOPPED {
                            break;
                        }
                    }
                    if status.dwCurrentState != SERVICE_STOPPED {
                        return None;
                    }
                }
                DeleteService(svc.0).ok()?;
                drop(svc);
                for _ in 0..40 {
                    if fs::remove_file(&path).is_ok() {
                        return Some(());
                    }
                    sleep(Duration::from_millis(100));
                }
                None
            }
            Err(e) if !remove && e.code() == ERROR_SERVICE_DOES_NOT_EXIST.to_hresult() => {
                // Never register a pre-existing or user-writable image. Create under the protected
                // system folder with its inherited ACL, and keep the source fixed while copying.
                let mut src = File::open(std::env::current_exe().ok()?).ok()?;
                let mut dest = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&path)
                    .ok()?;
                let copied = std::io::copy(&mut src, &mut dest)
                    .and_then(|_| dest.sync_all())
                    .is_ok();
                drop(dest);
                if copied {
                    if let Ok(h) = CreateServiceW(
                        scm.0,
                        NAME,
                        w!("Kite Sandbox Guard"),
                        SERVICE_ALL_ACCESS,
                        SERVICE_WIN32_OWN_PROCESS,
                        SERVICE_AUTO_START,
                        SERVICE_ERROR_NORMAL,
                        PCWSTR(image.as_ptr()),
                        None,
                        None,
                        None,
                        None,
                        None,
                    ) {
                        let svc = Service(h);
                        if StartServiceW(svc.0, None).is_ok() && wait_ready() {
                            return Some(());
                        }
                        let _ = ControlService(
                            svc.0,
                            SERVICE_CONTROL_STOP,
                            &mut SERVICE_STATUS::default(),
                        );
                        let _ = DeleteService(svc.0);
                    }
                }
                let _ = fs::remove_file(path);
                None
            }
            _ => None,
        }
    }
}
fn elevate(remove: bool) -> Option<bool> {
    let exe = wide(&std::env::current_exe().ok()?);
    unsafe {
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
            lpVerb: w!("runas"),
            lpFile: PCWSTR(exe.as_ptr()),
            lpParameters: if remove {
                w!("--guard-delete")
            } else {
                w!("--guard-create")
            },
            nShow: SW_HIDE.0,
            ..Default::default()
        };
        if let Err(e) = ShellExecuteExW(&mut info) {
            return (e.code() == ERROR_CANCELLED.to_hresult()).then_some(false);
        }
        let mut exit = 1;
        let done = WaitForSingleObject(info.hProcess, 60000) == WAIT_OBJECT_0
            && GetExitCodeProcess(info.hProcess, &mut exit).is_ok();
        let _ = CloseHandle(info.hProcess);
        (done && exit == 0).then_some(true)
    }
}
fn message(text: PCWSTR, style: MESSAGEBOX_STYLE) -> MESSAGEBOX_RESULT {
    unsafe { MessageBoxW(None, text, w!("Kite"), style | MB_SETFOREGROUND) }
}
pub fn run(action: &str) -> i32 {
    if kite_windows_runner::baseline::require_windows_10_22h2_or_later().is_err() {
        return 1;
    }
    match action {
        "--guard-service" => return i32::from(!super::guard_service::dispatch()),
        "--guard-create" | "--guard-delete" => {
            return i32::from(change(action == "--guard-delete").is_none())
        }
        "--guard-status" => return i32::from(status() != ENABLED),
        "--guard-dismiss" => return i32::from(status() != ENABLED && !remember(HIDDEN)),
        "--guard-enable" | "--guard-remove" => {}
        _ => return 2,
    }
    let remove = action == "--guard-remove";
    let installed = ready();
    if !remove && installed {
        return i32::from(!remember(ENABLED));
    }
    let question = if remove {
        w!("卸载本机所有用户的 Kite 沙箱服务？自动执行将暂停，完全访问的选择保持不变。")
    } else {
        w!("启用 Windows 沙箱？安装或修复本机网络隔离服务需要一次管理员确认，服务随 Windows 启动。安装不会授予完全访问权限。\n\n取消后仍可使用请求批准，或稍后在权限菜单中重试。")
    };
    let result = confirm(
        || message(question, MB_YESNO | MB_DEFBUTTON2 | MB_ICONQUESTION) == IDYES,
        || elevate(remove),
        || remove || ready(),
    );
    let selection = if result == 0 && !remove {
        ENABLED
    } else {
        HIDDEN
    };
    if (!remove || result == 0) && !remember(selection) {
        return 1;
    }
    result
}
fn confirm(
    prompt: impl FnOnce() -> bool,
    elevate: impl FnOnce() -> Option<bool>,
    verify: impl FnOnce() -> bool,
) -> i32 {
    if !prompt() {
        return 3;
    }
    match elevate() {
        Some(true) if verify() => 0,
        Some(false) => 3,
        _ => 1,
    }
}
#[test]
fn only_affirmative_choices_request_elevation() {
    assert_eq!(confirm(|| false, || panic!(), || panic!()), 3);
    assert_eq!(confirm(|| true, || Some(false), || panic!()), 3);
    assert_eq!(confirm(|| true, || None, || panic!()), 1);
    assert_eq!(confirm(|| true, || Some(true), || false), 1);
    assert_eq!(confirm(|| true, || Some(true), || true), 0);
}
