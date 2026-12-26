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
        Security::{
            AddAccessAllowedAce, CreateRestrictedToken, CreateWellKnownSid, GetTokenInformation,
            InitializeAcl, SetTokenInformation, TokenDefaultDacl, TokenElevation,
            TokenIntegrityLevel, TokenOwner, TokenUser, WinMediumLabelSid, ACL_REVISION,
            DISABLE_MAX_PRIVILEGE, LUA_TOKEN, PSID, SECURITY_MAX_SID_SIZE, SID_AND_ATTRIBUTES,
            TOKEN_ADJUST_DEFAULT, TOKEN_ASSIGN_PRIMARY, TOKEN_DEFAULT_DACL, TOKEN_DUPLICATE,
            TOKEN_ELEVATION, TOKEN_MANDATORY_LABEL, TOKEN_OWNER, TOKEN_QUERY, TOKEN_USER,
        },
        System::Threading::{
            CreateProcessAsUserW, GetCurrentProcess, GetExitCodeProcess, OpenProcessToken,
            WaitForSingleObject, PROCESS_INFORMATION, STARTF_USESTDHANDLES, STARTUPINFOW,
        },
    },
};

// Build only a less privileged child token for this disposable CI process.
// SAFER alone can leave the host's elevation flag set on Windows Server.
fn standard_user() -> HANDLE {
    unsafe {
        let mut current = HANDLE::default();
        OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_ADJUST_DEFAULT | TOKEN_ASSIGN_PRIMARY,
            &mut current,
        )
        .unwrap();
        let mut user = HANDLE::default();
        let restricted = CreateRestrictedToken(
            current,
            LUA_TOKEN | DISABLE_MAX_PRIVILEGE,
            None,
            None,
            None,
            &mut user,
        );
        CloseHandle(current).unwrap();
        restricted.unwrap();
        let mut bytes = [0u32; SECURITY_MAX_SID_SIZE as usize / 4];
        let mut size = std::mem::size_of_val(&bytes) as u32;
        let sid = PSID(bytes.as_mut_ptr().cast());
        CreateWellKnownSid(WinMediumLabelSid, PSID::default(), sid, &mut size).unwrap();
        let medium = TOKEN_MANDATORY_LABEL {
            Label: SID_AND_ATTRIBUTES {
                Sid: sid,
                Attributes: 0x20,
            },
        };
        SetTokenInformation(
            user,
            TokenIntegrityLevel,
            std::ptr::from_ref(&medium).cast(),
            size_of::<TOKEN_MANDATORY_LABEL>() as u32 + size,
        )
        .unwrap();
        // The hosted admin defaults to the Administrators group. That group
        // no longer grants access, including to the child's own named pipes.
        // Give the new token the ordinary user's owner and private default ACL.
        let mut info = [0usize; 32];
        let mut len = 0;
        GetTokenInformation(
            user,
            TokenUser,
            Some(info.as_mut_ptr().cast()),
            std::mem::size_of_val(&info) as u32,
            &mut len,
        )
        .unwrap();
        let owner = TOKEN_OWNER {
            Owner: (*info.as_ptr().cast::<TOKEN_USER>()).User.Sid,
        };
        SetTokenInformation(
            user,
            TokenOwner,
            std::ptr::from_ref(&owner).cast(),
            size_of::<TOKEN_OWNER>() as u32,
        )
        .unwrap();
        let mut storage = [0u32; 32];
        let acl = storage.as_mut_ptr().cast();
        InitializeAcl(acl, std::mem::size_of_val(&storage) as u32, ACL_REVISION).unwrap();
        AddAccessAllowedAce(acl, ACL_REVISION, 0x1000_0000, owner.Owner).unwrap();
        let defaults = TOKEN_DEFAULT_DACL { DefaultDacl: acl };
        SetTokenInformation(
            user,
            TokenDefaultDacl,
            std::ptr::from_ref(&defaults).cast(),
            size_of::<TOKEN_DEFAULT_DACL>() as u32,
        )
        .unwrap();
        let mut elevated = TOKEN_ELEVATION::default();
        let mut written = 0;
        GetTokenInformation(
            user,
            TokenElevation,
            Some(std::ptr::addr_of_mut!(elevated).cast()),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut written,
        )
        .unwrap();
        assert_eq!(
            elevated.TokenIsElevated, 0,
            "Windows still reports elevation"
        );
        user
    }
}

#[test]
#[ignore = "checks CI token before the installed runtime is built"]
fn standard_token_is_unelevated() {
    run_user_bun(
        "pipes",
        "tests/fixtures/unified-agent/windows-user-pipes.ts",
    );
}

#[test]
#[ignore = "requires installed test assets and an isolated hosted Windows runner"]
fn installed_shell_with_standard_user_rights() {
    assert_eq!(std::env::var("KITE_TEST_STANDARD_USER").as_deref(), Ok("1"));
    run_user_bun("suite","test --parallel=1 --max-concurrency=1 --timeout=120000 packages/agent/test/isolated/jobs/windows-native-bash.test.ts apps/service/test/isolated/windows-original-bash-consent.test.ts apps/service/test/isolated/windows-desktop-paths.test.ts");
}
fn run_user_bun(name: &str, args: &str) {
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
    let command = format!("\"{bun}\" {args}");
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
    let log =
        std::env::temp_dir().join(format!("kite-user-shell-{name}-{}.log", std::process::id()));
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
        let user = standard_user();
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
