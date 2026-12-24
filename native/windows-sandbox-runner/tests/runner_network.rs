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
fn guest() {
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
        std::thread::sleep(Duration::from_millis(300));
    }
    std::process::exit(code)
}
fn sample(profile: &Profile, root: &Path, good: &TcpListener, bad: &TcpListener) -> i32 {
    let text = |p: &Path| p.to_str().unwrap().to_owned();
    let bin = root.join("bin");
    let cwd = root.join("work");
    let data = root.join("data");
    let mut acl = StrictAppContainerAclLease::resources(
        profile,
        &text(&bin),
        &text(&data),
        &text(&cwd),
        false,
    )
    .unwrap();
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
    let raw = job::create_job(1).unwrap();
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
    acl.finish().unwrap();
    assert!((0..16).contains(&result), "unexpected exit {result}");
    for (listener, bit) in [(good, 1), (bad, 2)] {
        assert_eq!(listener.accept().is_ok(), result & bit != 0);
    }
    assert!(TcpStream::connect_timeout(&addr, Duration::from_millis(100)).is_err());
    result | ((inbound as i32) << 4)
}
struct Rules {
    sid: String,
    port: u16,
    active: bool,
}
impl Rules {
    fn change(&self, enable: bool) -> bool {
        let script = if enable {
            r#"
$blocks=@("1-$($port-1)","$($port+1)-65535")
New-NetFirewallRule -PolicyStore PersistentStore -Name $id -DisplayName $id -Package $sid -Action Block -Direction Outbound -Protocol TCP -RemotePort $blocks |Out-Null
New-NetFirewallRule -Name "$id-udp" -DisplayName "$id-udp" -Package $sid -Action Block -Direction Outbound -Protocol UDP |Out-Null
if (!(Get-NetFirewallRule -PolicyStore ActiveStore -Name $id)){throw "inactive"}
& $tool LoopbackExempt -a "-p=$sid"
if ($LASTEXITCODE -ne 0) {throw "exemption unavailable"}
"#
        } else {
            r#"
& $tool LoopbackExempt -d "-p=$sid"
foreach($key in @($id,"$id-udp")){
  Get-NetFirewallRule -Name $key -ErrorAction SilentlyContinue |Remove-NetFirewallRule
  if(Get-NetFirewallRule -Name $key -ErrorAction SilentlyContinue){throw "rule remains"}
}
$list=& $tool LoopbackExempt -s
if($LASTEXITCODE -ne 0 -or ($list -match [regex]::Escape($sid))){throw "cleanup unknown"}
"#
        };
        let prefix = r#"$ErrorActionPreference='Stop';$sid=$env:PROBE_SID;$port=[int]$env:PROBE_PORT;$id="kite-ci-$sid";$tool="$env:SystemRoot\System32\CheckNetIsolation.exe";"#;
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
        .env("PROBE_PORT", self.port.to_string())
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
    println!("network bits proxy=1 other=2 bind=4 self=8 inbound=16 before={before}");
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
    let mut rules = Rules {
        sid,
        port: good.local_addr().unwrap().port(),
        active: true,
    };
    let enabled = rules.change(true);
    let result = if enabled {
        Some((run(&profile), run(&other)))
    } else {
        None
    };
    assert!(rules.change(false), "cleanup unknown");
    rules.active = false;
    let after = run(&profile);
    println!("network trial current/cross={result:?} after={after} rules_removed=true");
    assert_eq!(after & 19, 0);
    profile.finish().unwrap();
    other.finish().unwrap();
    fs::remove_dir_all(root).unwrap();
}
