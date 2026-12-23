use kite_process_sandbox::{Children, Invocation, Network, Outcome, Resources};
use std::{
    collections::BTreeMap,
    fs,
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
    std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("examples")
        .join(format!("resource-client{}", std::env::consts::EXE_SUFFIX))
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
        network: if mode == "loopback" {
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
            launch(&mut resources, "reader", count, mode, &stop).unwrap()
        });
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
