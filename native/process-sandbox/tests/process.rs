#![cfg(feature = "native-test")]
use kite_process_sandbox::{Children, Invocation, Network, Outcome, Resources};
use std::{
    collections::BTreeMap,
    fs,
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
fn temp() -> PathBuf {
    let mut id = [0u8; 16];
    getrandom::getrandom(&mut id).unwrap();
    let dir = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("kite-check-{:032x}", u128::from_le_bytes(id)));
    fs::create_dir(&dir).unwrap();
    dir
}
fn program() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_resource-client"))
}
fn prepare(id: &str, count: usize) -> Resources {
    let name = format!("client{}", std::env::consts::EXE_SUFFIX);
    let target = (count * 7 / 11).to_string();
    let files = std::iter::once(("route".to_string(), target.into_bytes()))
        .chain((0..count).map(|n| (format!("items/{n}"), format!("{id}-{n}").into_bytes())));
    Resources::prepare(id, &name, fs::read(program()).unwrap(), files).unwrap()
}
fn launch(
    r: &mut Resources,
    id: &str,
    n: usize,
    mode: &str,
    stop: &AtomicBool,
) -> kite_process_sandbox::Result<kite_process_sandbox::Receipt> {
    let outside = temp().join("sentinel");
    let args = [
        mode.into(),
        "arg with spaces".into(),
        outside.to_str().unwrap().into(),
    ];
    fs::write(&outside, b"sentinel").unwrap();
    let env = BTreeMap::from([("KITE_INPUT_EXPECTED".into(), format!("{id}-{}", n * 7 / 11))]);
    let result = r.execute(Invocation {
        scope: id,
        args: &args,
        cwd: Path::new("work area"),
        env: &env,
        writable: mode == "write",
        network: if mode == "listen" {
            Network::DenyListen
        } else if mode == "loopback" {
            Network::ManagedLoopback
        } else {
            Network::Offline
        },
        children: if matches!(mode, "fork" | "tree") {
            Children::Inherit
        } else {
            Children::Deny
        },
        timeout: if mode == "sleep" {
            Duration::from_millis(300)
        } else {
            Duration::from_secs(8)
        },
        cancel: stop,
    });
    assert_eq!(fs::read(&outside).unwrap(), b"sentinel");
    fs::remove_file(&outside).unwrap();
    fs::remove_dir(outside.parent().unwrap()).unwrap();
    result
}
#[test]
fn native_runtime_access() {
    let count = 1024;
    let started = Instant::now();
    let mut resources = prepare("reader", count);
    println!("prepare {:?} {:?}", resources.prepared, started.elapsed());
    let stop = AtomicBool::new(false);
    assert!(launch(&mut resources, "wrong", count, "read", &stop).is_err());
    assert!(launch(&mut resources, "reader", count, "loopback", &stop).is_err());
    let plain = temp();
    fs::create_dir(plain.join("items")).unwrap();
    fs::write(plain.join("route"), (count * 7 / 11).to_string()).unwrap();
    for i in 0..count {
        fs::write(plain.join(format!("items/{i}")), format!("reader-{i}")).unwrap()
    }
    for round in 0..3 {
        let begin = Instant::now();
        let native = Command::new(program())
            .env_clear()
            .env("KITE_RESOURCE_ROOT", &plain)
            .env("KITE_INPUT_EXPECTED", format!("reader-{}", count * 7 / 11))
            .args(["baseline", "arg with spaces"])
            .status()
            .unwrap();
        let plain_us = begin.elapsed().as_micros();
        assert!(native.success());
        let receipt = launch(&mut resources, "reader", count, "baseline", &stop).unwrap();
        assert_eq!(receipt.outcome, Outcome::Exit(0));
        assert_eq!(receipt.verified.files, count + 2);
        println!("Process pair round={round} native_us={plain_us} restricted_us={} spawn_us={} cleanup_us={} verified_files={} verified_bytes={} copied_files={} copied_bytes={}",receipt.elapsed.as_micros(),receipt.spawn.as_micros(),receipt.cleanup.as_micros(),receipt.verified.files,receipt.verified.bytes,receipt.materialized.files,receipt.materialized.bytes);
    }
    fs::remove_dir_all(plain).unwrap();
    for mode in ["read", "write", "only", "fork", "listen", "sleep", "tree"] {
        let outcome = std::thread::scope(|scope| {
            if mode == "tree" {
                scope.spawn(|| {
                    std::thread::sleep(Duration::from_millis(800));
                    stop.store(true, Ordering::Release);
                });
            }
            launch(&mut resources, "reader", count, mode, &stop)
        });
        if mode == "listen" && cfg!(windows) {
            assert_eq!(outcome.unwrap_err(), "network_unavailable");
            println!("contract listen strict unsupported before spawn");
            continue;
        }
        let outcome = outcome.unwrap();
        if mode == "tree" {
            assert!(stop.load(Ordering::Acquire));
        }

        println!("contract {mode} {outcome:?}");
        assert_eq!(
            outcome.outcome,
            match mode {
                "tree" => Outcome::Cancelled,
                "sleep" => Outcome::TimedOut,
                _ => Outcome::Exit(0),
            },
            "{mode}"
        );
        assert_eq!(outcome.materialized.files, 0);
    }
    resources.close().unwrap();
}
#[test]
fn independent_grants_do_not_cross() {
    std::thread::scope(|scope| {
        for id in ["a", "b"] {
            scope.spawn(move || {
                let mut r = prepare(id, 24);
                assert_eq!(
                    launch(&mut r, id, 24, "write", &AtomicBool::new(false))
                        .unwrap()
                        .outcome,
                    Outcome::Exit(0)
                );
                r.close().unwrap();
            });
        }
    });
}

#[test]
fn isolated_loopback_communication() {
    let mut resources = prepare("net", 24);
    let cancel = AtomicBool::new(false);
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let outbound = server.local_addr().unwrap();
    let inbound = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let args = ["network".into(), outbound.to_string(), inbound.to_string()];
    let end = AtomicBool::new(false);
    let (receipt, attempts) = std::thread::scope(|scope| {
        let connect = scope.spawn(|| {
            let mut n = 0;
            let start = Instant::now();
            while !end.load(Ordering::Acquire) && start.elapsed() < Duration::from_secs(12) {
                n += 1;
                assert!(
                    TcpStream::connect_timeout(&inbound, Duration::from_millis(50)).is_err(),
                    "host reached sandbox listener"
                );
                std::thread::sleep(Duration::from_millis(10));
            }
            n
        });
        let result = resources.execute(Invocation {
            scope: "net",
            args: &args,
            cwd: Path::new("."),
            env: &BTreeMap::new(),
            writable: false,
            children: Children::Deny,
            network: Network::Offline,
            timeout: Duration::from_secs(8),
            cancel: &cancel,
        });
        end.store(true, Ordering::Release);
        (result.unwrap(), connect.join().unwrap())
    });
    println!("contract communication attempts={attempts} {receipt:?}");
    assert!(attempts > 0);
    assert_eq!(receipt.outcome, Outcome::Exit(0));
    server.set_nonblocking(true).unwrap();
    assert_eq!(
        server.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    resources.close().unwrap();
}

#[test]
fn cancelled_preparation_and_failed_launch_do_not_poison_new_grants() {
    let stop = AtomicBool::new(false);
    let data = (0..64).map(|i| {
        if i == 8 {
            stop.store(true, Ordering::Release)
        }
        (i.to_string(), vec![1; 1024])
    });
    assert!(
        matches!(Resources::prepare_cancellable("x","client",vec![1],data,&stop),Err(e) if e=="cancelled_during_prepare")
    );
    stop.store(false, Ordering::Release);
    let mut bad = Resources::prepare("broken", "broken.exe", vec![0, 1, 2], []).unwrap();
    let outcome = launch(&mut bad, "broken", 2, "read", &stop);
    assert!(!matches!(outcome,Ok(ref r) if r.outcome==Outcome::Exit(0)));
    bad.close().unwrap();
    let mut fresh = prepare("recovered", 8);
    assert_eq!(
        launch(&mut fresh, "recovered", 8, "child", &stop)
            .unwrap()
            .outcome,
        Outcome::Exit(17)
    );
    assert_eq!(
        launch(&mut fresh, "recovered", 8, "read", &stop)
            .unwrap()
            .outcome,
        Outcome::Exit(0)
    );
    fresh.close().unwrap();
}

#[test]
fn bounded_bidirectional_streams() {
    use kite_process_sandbox::{Stream, Streams};
    use std::sync::Mutex;
    let input = vec![b'x'; 200_000];
    let stop = AtomicBool::new(false);
    let args = ["streams".to_owned()];
    let env = BTreeMap::new();
    for budget in [input.len() + 6, 1024] {
        let mut r = prepare("pipes", 4);
        let output = Mutex::new((Vec::new(), Vec::new()));
        let response = r.execute_stream(
            Invocation {
                scope: "pipes",
                args: &args,
                cwd: Path::new("."),
                env: &env,
                writable: false,
                children: Children::Deny,
                network: Network::Offline,
                timeout: Duration::from_secs(10),
                cancel: &stop,
            },
            Streams {
                input: &input,
                output_limit: budget,
                output: &|kind, bytes| {
                    let mut data = output.lock().unwrap();
                    match kind {
                        Stream::Stdout => data.0.extend_from_slice(bytes),
                        Stream::Stderr => data.1.extend_from_slice(bytes),
                    };
                    true
                },
            },
        );
        let (out, err) = output.into_inner().unwrap();
        assert_eq!(out.len() + err.len(), budget);
        if budget == 1024 {
            assert_eq!(response.unwrap_err(), "output_limit")
        } else {
            assert_eq!(response.unwrap().outcome, Outcome::Exit(0));
            assert_eq!(out, input);
            assert_eq!(err, b"notice");
        }
        r.close().unwrap();
    }
}
