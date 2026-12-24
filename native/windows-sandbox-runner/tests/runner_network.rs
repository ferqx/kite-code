// Disposable hosted-Runner probe. No product entry point.
#![cfg(windows)]
use kite_windows_runner::{
    appcontainer_profile::{
        offline_environment, strict_profile_plan, StrictAppContainerAclLease,
        StrictAppContainerNetwork, TransientStrictAppContainerProfile as Profile,
    },
    job,
    process::{Identity, Launch},
    quote_argument,
};
use std::{
    fs,
    io::pipe,
    net::{TcpListener, TcpStream},
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::Path,
    process::Command,
    time::{Duration, Instant},
};
use windows::{
    core::PWSTR,
    Win32::{
        Foundation::{
            LocalFree, SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, HLOCAL, WAIT_OBJECT_0,
        },
        Security::Authorization::ConvertSidToStringSidW,
        System::Threading::WaitForSingleObject,
    },
};

#[test]
#[ignore]
fn peer() {
    let addr = std::env::var("SERVICE").unwrap().parse().unwrap();
    let success = TcpStream::connect_timeout(&addr, Duration::from_millis(350)).is_ok();
    std::process::exit(if success { 0 } else { 7 });
}
#[test]
#[ignore]
fn guest() {
    let data = std::path::PathBuf::from(std::env::var("INPUT_DIR").unwrap());
    let route = fs::read_to_string(data.join("route")).unwrap();
    let chosen = fs::read_to_string(data.join(route)).unwrap();
    assert_eq!(chosen, "selected");
    assert!(fs::write(data.join("denied"), "write").is_err());
    let newly_created = fs::read_to_string(data.join(".env")).is_ok();
    let linked = fs::read_to_string(data.join("alias")).is_ok();
    let addr = |which: &str| std::env::var(which).unwrap().parse().unwrap();
    let connect =
        |which: &str| TcpStream::connect_timeout(&addr(which), Duration::from_millis(350)).is_ok();
    let mut code = connect("PROXY") as i32 | ((connect("OTHER") as i32) << 1);
    if let Ok(listener) = TcpListener::bind(addr("SERVICE")) {
        code |= 4;
        listener.set_nonblocking(true).unwrap();
        if connect("SERVICE") {
            code |= 8;
        }
        let peer = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "peer", "--ignored", "--nocapture"])
            .status()
            .unwrap();
        if peer.success() {
            code |= 32;
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    std::process::exit(code | ((newly_created as i32) << 6) | ((linked as i32) << 7))
}
fn sample(profile: &Profile, root: &Path, good: &TcpListener, bad: &TcpListener) -> i32 {
    let text = |p: &Path| p.to_str().unwrap().to_owned();
    let bin = root.join("bin");
    let cwd = root.join("work");
    let data = root.join("data");
    let granting = Instant::now();
    let mut acl = StrictAppContainerAclLease::resources(
        profile,
        &text(&bin),
        &text(&data),
        &text(&cwd),
        false,
    )
    .unwrap();
    let grant = granting.elapsed();
    let outside_sid = || {
        kite_windows_runner::acl::has_ace_for_sid(
            &text(&root.join("outside")),
            profile.sid(),
            kite_windows_runner::acl::ACCESS_ALLOWED_ACE_TYPE,
        )
        .unwrap()
    };
    let during = outside_sid();
    fs::write(data.join(".env"), "synthetic").unwrap();
    let exe = text(&bin.join("client.exe"));
    let command = format!(
        "{} --exact guest --ignored --nocapture",
        quote_argument(&exe)
    );
    let addr = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let mut env = offline_environment(&text(&cwd)).unwrap();
    env.insert("INPUT_DIR".into(), text(&data));
    for (key, endpoint) in [
        ("PROXY", good.local_addr().unwrap()),
        ("OTHER", bad.local_addr().unwrap()),
        ("SERVICE", addr),
    ] {
        env.insert(key.into(), endpoint.to_string());
    }
    let mut block = Vec::new();
    for (key, value) in env {
        block.extend(format!("{key}={value}\0").encode_utf16());
    }
    block.push(0);
    let (stdin, _w) = pipe().unwrap();
    let (_r, stdout) = pipe().unwrap();
    let (_r2, stderr) = pipe().unwrap();
    let handles = [
        HANDLE(stdin.as_raw_handle()),
        HANDLE(stdout.as_raw_handle()),
        HANDLE(stderr.as_raw_handle()),
    ];
    for h in handles {
        unsafe { SetHandleInformation(h, HANDLE_FLAG_INHERIT.0, HANDLE_FLAG_INHERIT) }.unwrap();
    }
    let raw = job::create_job(2).unwrap();
    let _owner = unsafe { OwnedHandle::from_raw_handle(raw.0) };
    let child = Launch {
        image: &exe,
        command_line: &command,
        cwd: &text(&cwd),
        environment: &block,
        streams: handles,
    }
    .start(raw, Identity::Container(profile))
    .unwrap();
    let start = Instant::now();
    let mut inbound = false;
    while unsafe { WaitForSingleObject(child.process_handle(), 10) } != WAIT_OBJECT_0 {
        assert!(start.elapsed() < Duration::from_secs(8));
        inbound |= TcpStream::connect_timeout(&addr, Duration::from_millis(50)).is_ok();
    }
    let result = job::child_exit_code(child.process_handle()).unwrap() as i32;
    assert!(job::terminate_job_and_confirm(raw, 5000).confirmed());
    drop(child);
    let revoking = Instant::now();
    acl.finish().unwrap();
    let revoke = revoking.elapsed();
    let remaining = kite_windows_runner::acl::has_ace_for_sid(
        &text(&data.join("items/2050")),
        profile.sid(),
        kite_windows_runner::acl::ACCESS_ALLOWED_ACE_TYPE,
    )
    .unwrap();
    let retained = outside_sid();
    println!(
        "linked outside sid during={during} after={retained} directory_safe={}",
        !during && !retained && result & 192 == 0
    );
    assert!(!retained);
    println!("directory trial files=2304 grant={grant:?} revoke={revoke:?} late_file={} linked={} remaining={remaining}", result&64!=0,result&128!=0);
    fs::remove_file(data.join(".env")).unwrap();
    assert!(!remaining);
    assert!(
        (0..256).contains(&result) && result & 16 == 0,
        "unexpected exit {result}"
    );
    let result = result & 63;
    for (listener, bit) in [(good, 1), (bad, 2)] {
        assert_eq!(listener.accept().is_ok(), result & bit != 0);
    }
    assert!(TcpStream::connect_timeout(&addr, Duration::from_millis(100)).is_err());
    result | ((inbound as i32) << 4)
}
use windows::{
    core::{GUID, PCWSTR},
    Win32::{NetworkManagement::WindowsFilteringPlatform::*, Security::PSECURITY_DESCRIPTOR},
};
struct Engine(HANDLE, Vec<u64>);
impl Engine {
    fn verify_removed(mut self) {
        let mut observer = HANDLE::default();
        unsafe {
            assert_eq!(
                FwpmEngineOpen0(PCWSTR::null(), 10, None, None, &mut observer),
                0
            );
            let _observer = Engine(observer, vec![]);
            assert_eq!(self.1.len(), 4);
            assert_eq!(FwpmEngineClose0(self.0), 0);
            self.0 = HANDLE::default();
            for id in &self.1 {
                let mut ptr = std::ptr::null_mut();
                let status = FwpmFilterGetById0(observer, *id, &mut ptr);
                if !ptr.is_null() {
                    FwpmFreeMemory0((&mut ptr as *mut *mut FWPM_FILTER0).cast());
                }
                assert_eq!(
                    status,
                    windows::Win32::Foundation::FWP_E_FILTER_NOT_FOUND.0 as u32
                );
            }
        }
        println!("WFP removed filters={}", self.1.len());
    }
}
impl Drop for Engine {
    fn drop(&mut self) {
        unsafe {
            if !self.0.is_invalid() {
                let _ = FwpmEngineClose0(self.0);
            }
        }
    }
}
fn block_except(profile: &Profile, port: u16) -> Engine {
    let mut engine = HANDLE::default();
    let session = FWPM_SESSION0 {
        flags: FWPM_SESSION_FLAG_DYNAMIC,
        ..Default::default()
    };
    unsafe {
        assert_eq!(
            FwpmEngineOpen0(PCWSTR::null(), 10, None, Some(&session), &mut engine),
            0
        );
    }
    let mut owner = Engine(engine, vec![]);
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).unwrap();
    let mut title: Vec<_> = "Kite disposable SID scope\0".encode_utf16().collect();
    let display = FWPM_DISPLAY_DATA0 {
        name: PWSTR(title.as_mut_ptr()),
        ..Default::default()
    };
    let sub = FWPM_SUBLAYER0 {
        subLayerKey: GUID::from_u128(u128::from_le_bytes(bytes)),
        displayData: display,
        weight: 0x7000,
        ..Default::default()
    };
    unsafe {
        assert_eq!(
            FwpmSubLayerAdd0(engine, &sub, PSECURITY_DESCRIPTOR::default()),
            0
        );
    }
    let package = FWPM_FILTER_CONDITION0 {
        fieldKey: FWPM_CONDITION_ALE_PACKAGE_ID,
        matchType: FWP_MATCH_EQUAL,
        conditionValue: FWP_CONDITION_VALUE0 {
            r#type: FWP_SID,
            Anonymous: FWP_CONDITION_VALUE0_0 {
                sid: profile.sid().0.cast(),
            },
        },
    };
    let mut block = |layer, mut conditions: Vec<FWPM_FILTER_CONDITION0>| {
        let mut filter = FWPM_FILTER0 {
            displayData: display,
            layerKey: layer,
            subLayerKey: sub.subLayerKey,
            numFilterConditions: conditions.len() as u32,
            filterCondition: conditions.as_mut_ptr(),
            ..Default::default()
        };
        filter.action.r#type = FWP_ACTION_BLOCK;
        let mut id = 0;
        unsafe {
            assert_eq!(
                FwpmFilterAdd0(
                    engine,
                    &filter,
                    PSECURITY_DESCRIPTOR::default(),
                    Some(&mut id)
                ),
                0
            );
        }
        owner.1.push(id);
    };
    block(FWPM_LAYER_ALE_AUTH_CONNECT_V6, vec![package]);
    for (field, kind, value) in [
        (
            FWPM_CONDITION_IP_REMOTE_PORT,
            FWP_UINT16,
            FWP_CONDITION_VALUE0_0 { uint16: port },
        ),
        (
            FWPM_CONDITION_IP_PROTOCOL,
            FWP_UINT8,
            FWP_CONDITION_VALUE0_0 { uint8: 6 },
        ),
        (
            FWPM_CONDITION_IP_REMOTE_ADDRESS,
            FWP_UINT32,
            FWP_CONDITION_VALUE0_0 { uint32: 0x7f000001 },
        ),
    ] {
        let clause = FWPM_FILTER_CONDITION0 {
            fieldKey: field,
            matchType: FWP_MATCH_NOT_EQUAL,
            conditionValue: FWP_CONDITION_VALUE0 {
                r#type: kind,
                Anonymous: value,
            },
        };
        block(FWPM_LAYER_ALE_AUTH_CONNECT_V4, vec![package, clause]);
    }
    owner
}
struct Rules {
    sid: String,

    active: bool,
}
impl Rules {
    fn change(&self, enable: bool) -> bool {
        let script = if enable {
            r#"
& $tool LoopbackExempt -a "-p=$sid"
if ($LASTEXITCODE -ne 0) {throw "exemption unavailable"}
"#
        } else {
            r#"
& $tool LoopbackExempt -d "-p=$sid"
$list=& $tool LoopbackExempt -s
if($LASTEXITCODE -ne 0 -or ($list -match [regex]::Escape($sid))){throw "cleanup unknown"}
"#
        };
        let prefix = r#"$ErrorActionPreference='Stop';$sid=$env:PROBE_SID;$tool="$env:SystemRoot\System32\CheckNetIsolation.exe";"#;
        Command::new(
            Path::new(&std::env::var("SystemRoot").unwrap())
                .join("System32/WindowsPowerShell/v1.0/powershell.exe"),
        )
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &format!("{prefix}{script}"),
        ])
        .env("PROBE_SID", &self.sid)
        .status()
        .is_ok_and(|s| s.success())
    }
}
impl Drop for Rules {
    fn drop(&mut self) {
        if self.active {
            let _ = self.change(false);
        }
    }
}
#[test]
#[ignore]
fn network_scope() {
    assert_eq!(
        std::env::var("PROBE_RUNNER").as_deref(),
        Ok("github-hosted")
    );
    assert_eq!(
        std::env::var("GITHUB_EVENT_NAME").as_deref(),
        Ok("workflow_dispatch")
    );
    assert_eq!(
        std::env::var("GITHUB_REPOSITORY").as_deref(),
        Ok("ferqx/kite-code")
    );
    assert_eq!(
        std::env::var("GITHUB_REF_NAME").as_deref(),
        Ok("codex/auto-native-process-20261223")
    );
    let create = || {
        let mut bytes = [0u8; 16];
        getrandom::getrandom(&mut bytes).unwrap();
        Profile::create(
            strict_profile_plan(
                &format!("kitecode.{:032x}", u128::from_le_bytes(bytes)),
                StrictAppContainerNetwork::Off,
            )
            .unwrap(),
        )
        .unwrap()
    };
    let profile = create();
    let other = create();
    let root = std::env::temp_dir().join(profile.name());
    fs::create_dir(&root).unwrap();
    for path in ["bin", "work", "data"] {
        fs::create_dir(root.join(path)).unwrap();
    }
    fs::copy(
        std::env::current_exe().unwrap(),
        root.join("bin/client.exe"),
    )
    .unwrap();
    let listener = || {
        let s = TcpListener::bind("127.0.0.1:0").unwrap();
        let _connection = TcpStream::connect(s.local_addr().unwrap()).unwrap();
        drop(s.accept().unwrap());
        s.set_nonblocking(true).unwrap();
        s
    };
    let data = root.join("data");
    fs::create_dir(data.join("items")).unwrap();
    for n in 0..2304 {
        fs::write(
            data.join("items").join(n.to_string()),
            if n == 2050 {
                "selected"
            } else {
                "not selected"
            },
        )
        .unwrap();
    }
    fs::write(data.join("route"), "items/2050").unwrap();
    fs::write(root.join("outside"), "synthetic").unwrap();
    fs::hard_link(root.join("outside"), data.join("alias")).unwrap();
    let good = listener();
    let bad = listener();
    let mut ptr = PWSTR::null();
    unsafe { ConvertSidToStringSidW(profile.sid(), &mut ptr) }.unwrap();
    let sid = unsafe { ptr.to_string() }.unwrap();
    unsafe {
        let _ = LocalFree(HLOCAL(ptr.0.cast()));
    }
    assert!(sid.starts_with("S-1-15-2-"));
    let run = |p| sample(p, &root, &good, &bad);
    let before = run(&profile);
    println!("network bits proxy=1 other=2 bind=4 self=8 inbound=16 peer=32 before={before}");
    assert_eq!(before & 19, 0);
    let tool =
        Path::new(&std::env::var("SystemRoot").unwrap()).join("System32/CheckNetIsolation.exe");
    if !tool.is_file() {
        println!("network trial unavailable: CheckNetIsolation absent");
        profile.finish().unwrap();
        other.finish().unwrap();
        fs::remove_dir_all(root).unwrap();
        return;
    }
    let filters = block_except(&profile, good.local_addr().unwrap().port());
    let mut rules = Rules { sid, active: true };
    let enabled = rules.change(true);
    let result = if enabled {
        Some((run(&profile), run(&other)))
    } else {
        None
    };
    assert!(rules.change(false), "cleanup unknown");
    rules.active = false;
    filters.verify_removed();
    let after = run(&profile);
    println!("network trial current/cross={result:?} after={after} rules_removed=true");
    assert_eq!(after & 19, 0);
    let (current, cross) = result.expect("exemption absent");
    assert_eq!(current & 19, 1, "only proxy reachable");
    assert_eq!(cross & 19, 0, "other task isolated");
    assert_eq!(before & 32, 32, "offline same-task process");
    profile.finish().unwrap();
    other.finish().unwrap();
    fs::remove_dir_all(root).unwrap();
}
