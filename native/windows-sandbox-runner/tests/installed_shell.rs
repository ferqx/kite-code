//! Hosted CI starts elevated. Drop admin rights for the existing end-to-end
//! tests without adding accounts, changing policy or replacing the product's
//! token check. Both suites require a real non-elevated token in this run.
#![cfg(windows)]
use std::{
    fs::{self, File},
    mem::size_of,
    os::windows::io::AsRawHandle,
    path::Path,
};
use windows::{
    core::{PCWSTR, PWSTR},
    Win32::{
        Foundation::{
            CloseHandle, SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, WAIT_OBJECT_0,
        },
        Security::{AppLocker::*, SAFER_LEVEL_HANDLE},
        System::Threading::{
            CreateProcessAsUserW, GetExitCodeProcess, WaitForSingleObject, PROCESS_INFORMATION,
            STARTF_USESTDHANDLES, STARTUPINFOW,
        },
    },
};

#[test]
#[ignore = "requires installed test assets and an isolated hosted Windows runner"]
fn installed_shell_with_standard_user_rights() {
    assert_eq!(std::env::var("KITE_TEST_STANDARD_USER").as_deref(), Ok("1"));
    let binary = std::env::split_paths(&std::env::var_os("PATH").unwrap())
        .filter(|p| p.is_absolute())
        .map(|p| p.join("bun.exe"))
        .find(|p| p.is_file())
        .unwrap();
    let bun = binary.to_str().unwrap();
    let repo = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap();
    let command=format!("\"{bun}\" test --parallel=1 --max-concurrency=1 --timeout=120000 packages/agent/test/isolated/jobs/windows-native-bash.test.ts apps/service/test/isolated/windows-original-bash-consent.test.ts");
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
    let log = std::env::temp_dir().join(format!("kite-user-shell-{}.log", std::process::id()));
    let input = File::open("NUL").unwrap();
    let out = File::create_new(&log).unwrap();
    let mut info = PROCESS_INFORMATION::default();
    let startup = STARTUPINFOW {
        cb: size_of::<STARTUPINFOW>() as u32,
        dwFlags: STARTF_USESTDHANDLES,
        hStdInput: HANDLE(input.as_raw_handle()),
        hStdOutput: HANDLE(out.as_raw_handle()),
        hStdError: HANDLE(out.as_raw_handle()),
        ..Default::default()
    };
    let mut exit = 0;
    unsafe {
        for handle in [startup.hStdInput, startup.hStdOutput] {
            SetHandleInformation(handle, HANDLE_FLAG_INHERIT.0, HANDLE_FLAG_INHERIT).unwrap();
        }
        let mut level = SAFER_LEVEL_HANDLE::default();
        SaferCreateLevel(
            SAFER_SCOPEID_USER,
            SAFER_LEVELID_NORMALUSER,
            SAFER_LEVEL_OPEN,
            &mut level,
            None,
        )
        .unwrap();
        let mut user = HANDLE::default();
        SaferComputeTokenFromLevel(
            level,
            HANDLE::default(),
            &mut user,
            Default::default(),
            None,
        )
        .unwrap();
        SaferCloseLevel(level).unwrap();
        let child = CreateProcessAsUserW(
            user,
            PCWSTR(wide(bun).as_ptr()),
            PWSTR(wide(&command).as_mut_ptr()),
            None,
            None,
            true,
            Default::default(),
            None,
            PCWSTR(wide(repo.to_str().unwrap()).as_ptr()),
            &startup,
            &mut info,
        );
        CloseHandle(user).unwrap();
        child.unwrap();
        CloseHandle(info.hThread).unwrap();
        assert_eq!(WaitForSingleObject(info.hProcess, 240_000), WAIT_OBJECT_0);
        GetExitCodeProcess(info.hProcess, &mut exit).unwrap();
        CloseHandle(info.hProcess).unwrap();
    }
    drop(out);
    println!("{}", String::from_utf8_lossy(&fs::read(&log).unwrap()));
    fs::remove_file(log).unwrap();
    assert_eq!(exit, 0);
}
