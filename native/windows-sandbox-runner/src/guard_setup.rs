//! Fixed operations only. Neither the SCM image path nor its arguments come from the caller.
use kite_windows_runner::network_guard::{acquire, service_pid, status, target, ENABLED, NAME};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Seek},
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
    thread::sleep,
    time::Duration,
};
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::*,
        Storage::FileSystem::{
            FileDispositionInfo, GetFileInformationByHandle, SetFileInformationByHandle,
            BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ATTRIBUTE_READONLY,
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_GENERIC_READ, FILE_SHARE_READ,
        },
        System::{Services::*, Threading::*},
        UI::{Shell::*, WindowsAndMessaging::SW_HIDE},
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
fn ready() -> bool {
    acquire().is_some()
}
fn wait_ready() -> bool {
    ready()
        || (0..80).any(|_| {
            sleep(Duration::from_millis(100));
            ready()
        })
}
// Pin the fixed Program Files image before deleting its SCM registration.
// A sharing violation must leave a stopped service that can be retried.
fn pin_image(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .access_mode(FILE_GENERIC_READ.0 | DELETE.0)
        .share_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }?;
    if info.nNumberOfLinks != 1
        || info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT.0 | FILE_ATTRIBUTE_READONLY.0) != 0
        || !file.metadata()?.is_file()
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(file)
}

fn delete_image(file: File) -> io::Result<()> {
    let info = FILE_DISPOSITION_INFO {
        DeleteFile: BOOLEAN(1),
    };
    unsafe {
        SetFileInformationByHandle(
            HANDLE(file.as_raw_handle()),
            FileDispositionInfo,
            std::ptr::from_ref(&info).cast(),
            std::mem::size_of_val(&info) as u32,
        )
    }?;
    Ok(())
}

fn create_image(
    path: &Path,
    source: &mut File,
    still_absent: impl FnOnce() -> bool,
) -> io::Result<File> {
    let create = || {
        OpenOptions::new()
            .write(true)
            .share_mode(0)
            .create_new(true)
            .open(path)
    };
    match create() {
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            // Only recover an orphan identical to this installer. Never reuse its ACL.
            let orphan = pin_image(path)?;
            if !still_absent()
                || orphan.metadata()?.len() != source.metadata()?.len()
                || kite_windows_runner::sha256_reader(&orphan)?
                    != kite_windows_runner::sha256_reader(&*source)?
            {
                return Err(e);
            }
            source.rewind()?;
            delete_image(orphan)?;
            create()
        }
        result => result,
    }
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
                let mut retries = 40;
                let pinned = loop {
                    match pin_image(&path) {
                        Ok(file) => break Some(file),
                        Err(e) if e.kind() == io::ErrorKind::NotFound => break None,
                        Err(e)
                            if e.raw_os_error() == Some(ERROR_SHARING_VIOLATION.0 as i32)
                                && retries > 0 =>
                        {
                            retries -= 1;
                            sleep(Duration::from_millis(100));
                        }
                        Err(_) => return None,
                    }
                };
                DeleteService(svc.0).ok()?;
                if let Some(file) = pinned {
                    delete_image(file).ok()?;
                }
                Some(())
            }
            Err(e) if !remove && e.code() == ERROR_SERVICE_DOES_NOT_EXIST.to_hresult() => {
                // Never register a pre-existing or user-writable image. Create under the protected
                // system folder with its inherited ACL, and keep the source fixed while copying.
                let mut src = OpenOptions::new()
                    .read(true)
                    .share_mode(FILE_SHARE_READ.0)
                    .open(std::env::current_exe().ok()?)
                    .ok()?;
                let mut dest = create_image(&path, &mut src, || {
                    match OpenServiceW(scm.0, NAME, SERVICE_QUERY_STATUS) {
                        Ok(handle) => {
                            drop(Service(handle));
                            false
                        }
                        Err(e) => e.code() == ERROR_SERVICE_DOES_NOT_EXIST.to_hresult(),
                    }
                })
                .ok()?;
                let copied = std::io::copy(&mut src, &mut dest)
                    .and_then(|_| dest.sync_all())
                    .is_ok();
                if copied {
                    let created = CreateServiceW(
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
                    );
                    drop(dest);
                    if let Ok(h) = created {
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
                } else {
                    drop(dest);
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
// Check both the initial request and the elevated invocation against the UAC label.
fn matches_action(image: &Path, action: &str) -> bool {
    let Some(name) = image.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    if name.eq_ignore_ascii_case("Install Kite Sandbox Server.exe") {
        matches!(
            action,
            "--guard-enable" | "--guard-request" | "--guard-create"
        )
    } else if name.eq_ignore_ascii_case("Uninstall Kite Sandbox Server.exe") {
        matches!(action, "--guard-remove" | "--guard-delete")
    } else {
        true
    }
}

pub fn run(action: &str) -> i32 {
    if !std::env::current_exe().is_ok_and(|image| matches_action(&image, action)) {
        return 2;
    }
    if kite_windows_runner::baseline::require_windows_10_22h2_or_later().is_err() {
        return 1;
    }
    match action {
        "--guard-service" => return i32::from(!super::guard_service::dispatch()),
        "--guard-create" | "--guard-delete" => {
            return i32::from(change(action == "--guard-delete").is_none())
        }
        "--guard-status" => return i32::from(status() != ENABLED),
        "--guard-enable" | "--guard-request" | "--guard-remove" => {}
        _ => return 2,
    }
    let remove = action == "--guard-remove";
    configure(remove, ready, || elevate(remove))
}

fn configure(
    remove: bool,
    ready: impl Fn() -> bool,
    elevate: impl FnOnce() -> Option<bool>,
) -> i32 {
    if !remove && ready() {
        return 0;
    }
    match elevate() {
        Some(true) if remove || ready() => 0,
        Some(false) => 3,
        _ => 1,
    }
}

#[test]
fn recover_only_matching_unregistered_images() {
    let dir = std::env::temp_dir().join(format!("kite-orphan-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let path = dir.join("service.exe");
    let original = dir.join("source.exe");
    fs::write(&original, b"kite").unwrap();
    let create = |absent| create_image(&path, &mut File::open(&original).unwrap(), || absent);
    fs::write(&path, b"else").unwrap();
    assert!(create(true).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"else");
    fs::write(&path, b"kite").unwrap();
    assert!(create(false).is_err());
    let lock = File::open(&path).unwrap();
    assert!(create(true).is_err());
    drop(lock);
    let alias = dir.join("alias");
    fs::hard_link(&path, &alias).unwrap();
    assert!(create(true).is_err());
    fs::remove_file(alias).unwrap();
    let mut src = File::open(&original).unwrap();
    let mut new_image = create_image(&path, &mut src, || true).unwrap();
    assert_eq!(new_image.metadata().unwrap().len(), 0);
    assert_eq!(io::copy(&mut src, &mut new_image).unwrap(), 4);
    drop(new_image);
    delete_image(pin_image(&path).unwrap()).unwrap();
    fs::remove_file(original).unwrap();
    fs::remove_dir(dir).unwrap();
}

#[test]
fn consent_names_match_both_stages() {
    let install = Path::new("Install Kite Sandbox Server.exe");
    let remove = Path::new("Uninstall Kite Sandbox Server.exe");
    for action in ["--guard-enable", "--guard-request", "--guard-create"] {
        assert!(matches_action(install, action));
        assert!(!matches_action(remove, action));
    }
    for action in ["--guard-remove", "--guard-delete"] {
        assert!(!matches_action(install, action));
        assert!(matches_action(remove, action));
    }
    assert!(matches_action(
        Path::new("KiteSandboxGuard.exe"),
        "--guard-service"
    ));
}

#[test]
fn enable_uses_only_system_elevation_and_rechecks_service() {
    assert_eq!(configure(false, || true, || panic!()), 0);
    assert_eq!(configure(false, || false, || Some(false)), 3);
    assert_eq!(configure(false, || false, || None), 1);
    assert_eq!(configure(false, || false, || Some(true)), 1);
    let installed = std::cell::Cell::new(false);
    assert_eq!(
        configure(
            false,
            || installed.get(),
            || {
                installed.set(true);
                Some(true)
            }
        ),
        0
    );
}

#[test]
fn removal_goes_directly_to_system_elevation() {
    assert_eq!(configure(true, || panic!(), || Some(false)), 3);
    assert_eq!(configure(true, || panic!(), || None), 1);
    assert_eq!(configure(true, || panic!(), || Some(true)), 0);
}
