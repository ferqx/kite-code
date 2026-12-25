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
        assert_eq!(receipt.stages.same_identity, count + 2);
        if round > 0 {
            assert_eq!(receipt.stages.resources_read.files, 1);
        }
        println!("Resource timings {:?}", receipt.stages);
        println!("Process pair round={round} native_us={plain_us} restricted_us={} spawn_us={} cleanup_us={} verified_files={} verified_bytes={} same_identity={} reread_bytes={}",receipt.elapsed.as_micros(),receipt.spawn.as_micros(),receipt.cleanup.as_micros(),receipt.verified.files,receipt.verified.bytes,receipt.stages.same_identity,receipt.stages.resources_read.bytes);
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
        assert_eq!(outcome.stages.same_identity, count + 2);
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
    use std::sync::mpsc::sync_channel;
    let input = vec![b'x'; 200_000];
    let stop = AtomicBool::new(false);
    let args = ["streams".to_owned()];
    let env = BTreeMap::new();
    let mut r = prepare("pipes", 4);
    for budget in [1024, input.len() + 6] {
        let (tx, rx) = sync_channel(128);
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
                output: Some(tx),
            },
        );
        let (mut out, mut err) = (Vec::new(), Vec::new());
        for (kind, bytes) in rx {
            match kind {
                Stream::Stdout => out.extend(bytes),
                Stream::Stderr => err.extend(bytes),
            }
        }
        assert_eq!(out.len() + err.len(), budget);
        if budget == 1024 {
            assert_eq!(response.unwrap_err(), "output_limit")
        } else {
            assert_eq!(response.unwrap().outcome, Outcome::Exit(0));
            assert_eq!(out, input);
            assert_eq!(err, b"notice");
        }
    }
    for disconnected in [false, true] {
        let (tx, rx) = sync_channel(1);
        let _held = if disconnected {
            drop(rx);
            None
        } else {
            Some(rx)
        };
        let result = r.execute_stream(
            Invocation {
                scope: "pipes",
                args: &args,
                cwd: Path::new("."),
                env: &env,
                writable: false,
                children: Children::Deny,
                network: Network::Offline,
                timeout: Duration::from_secs(8),
                cancel: &stop,
            },
            Streams {
                input: &input,
                output_limit: input.len() + 6,
                output: Some(tx),
            },
        );
        assert_eq!(
            result.unwrap_err(),
            if disconnected {
                "stream_closed"
            } else {
                "stream_backpressure"
            }
        );
    }
    let large = vec![1; 8 * 1024 * 1024];
    let result = r
        .execute_stream(
            Invocation {
                scope: "pipes",
                args: &["sleep".into()],
                cwd: Path::new("."),
                env: &env,
                writable: false,
                children: Children::Deny,
                network: Network::Offline,
                timeout: Duration::from_millis(400),
                cancel: &stop,
            },
            Streams {
                input: &large,
                output_limit: 10,
                output: None,
            },
        )
        .unwrap();
    assert_eq!(result.outcome, Outcome::TimedOut);
    assert_eq!(
        launch(&mut r, "pipes", 4, "read", &stop).unwrap().outcome,
        Outcome::Exit(0)
    );
    r.close().unwrap();
}

#[cfg(windows)]
#[test]
fn system_process_keeps_missing_arguments_absent_and_only_returns_a_created_file() {
    use kite_process_sandbox::system_image::{digest, execute};
    let program = "tar.exe";
    let id = digest(program).unwrap();
    let stop = AtomicBool::new(false);
    let run = |args: &[&str], data: &[(String, Vec<u8>)]| {
        execute(
            program,
            &id,
            &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
            data,
            Some("archive.tar"),
            &stop,
        )
    };
    let absent = run(&["-tf", "archive.tar"], &[]).unwrap();
    assert_ne!(absent.code, 0);
    assert!(absent.output.is_none());
    let created = run(
        &["-cf", "archive.tar", "item.txt"],
        &[("item.txt".into(), b"verified-content".to_vec())],
    )
    .unwrap();
    assert_eq!(
        created.code,
        0,
        "{}",
        String::from_utf8_lossy(&created.stderr)
    );
    assert!(created
        .output
        .unwrap()
        .windows(16)
        .any(|w| w == b"verified-content"));
    assert!(execute(program, "changed", &[], &[], None, &stop).is_err());
}

#[cfg(windows)]
#[test]
fn original_view_serializes_grants_and_revokes_after_cancellation() {
    use kite_process_sandbox::system_image::execute_original;
    use kite_windows_runner::{private_dir, resource_handle::checked_file, sha256_hex};
    use std::{io::Write, os::windows::io::AsRawHandle};
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{FileIdInfo, GetFileInformationByHandleEx, FILE_ID_INFO},
    };
    let parent = temp();
    let root = parent.join("project");
    let control = parent.join("authority");
    let cwd = root.join("任务 files");
    for path in [&root, &control, &cwd] {
        private_dir::create(path).unwrap()
    }
    let image = fs::read(program()).unwrap();
    let digest = sha256_hex(&image);
    for (name, bytes) in [
        ("reader.exe", image.as_slice()),
        ("route", b"value.txt"),
        ("value.txt", b"sample"),
    ] {
        private_dir::new_file(&cwd.join(name))
            .unwrap()
            .write_all(bytes)
            .unwrap()
    }
    private_dir::new_file(&root.join("outside-view"))
        .unwrap()
        .write_all(b"outside")
        .unwrap();
    let entry = |name: &str| {
        let path = if name.is_empty() {
            cwd.clone()
        } else {
            cwd.join(name.trim_end_matches('/'))
        };
        let handle = checked_file(&path, name.is_empty() || name.ends_with('/'), u64::MAX).unwrap();
        let mut id = FILE_ID_INFO::default();
        unsafe {
            GetFileInformationByHandleEx(
                HANDLE(handle.as_raw_handle()),
                FileIdInfo,
                std::ptr::addr_of_mut!(id).cast(),
                std::mem::size_of_val(&id) as u32,
            )
        }
        .unwrap();
        (
            name.to_owned(),
            format!(
                "{}:{}",
                id.VolumeSerialNumber,
                u128::from_le_bytes(id.FileId.Identifier)
            ),
        )
    };
    let entries = ["", "reader.exe"].map(entry);
    let run = |args: &[String], stop: &AtomicBool| {
        execute_original(
            &control,
            root.to_str().unwrap(),
            cwd.to_str().unwrap(),
            "reader.exe",
            &digest,
            args,
            &entries,
            false,
            false,
            &[],
            None,
            stop,
        )
    };
    let stop = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let first = scope.spawn(|| run(&["sleep".into()], &stop));
        let start = Instant::now();
        while fs::read_dir(&control).unwrap().count() == 0
            && start.elapsed() < Duration::from_secs(5)
        {
            std::thread::sleep(Duration::from_millis(5));
        }
        let second = scope.spawn(|| run(&[], &AtomicBool::new(false)));
        std::thread::sleep(Duration::from_millis(200));
        stop.store(true, Ordering::Release);
        assert!(matches!(
            first.join().unwrap().as_ref().err().map(String::as_str),
            Some("process_cancelled" | "cancelled_before_spawn")
        ));
        let done = second.join().unwrap().unwrap();
        assert_eq!(done.code, 0, "{}", String::from_utf8_lossy(&done.stderr));
        assert_eq!(
            String::from_utf8(done.stdout).unwrap().trim(),
            format!("{}|sample", cwd.display())
        );
    });
    assert_eq!(fs::read_dir(&control).unwrap().count(), 0);
    private_dir::verify(&checked_file(&cwd, true, 0).unwrap(), true).unwrap();
    let tree = cwd.join("resources");
    private_dir::create(&tree).unwrap();
    let child = tree.join("nested");
    private_dir::create(&child).unwrap();
    let selection = ["", "reader.exe", "resources/"].map(entry);
    let probe = || {
        execute_original(
            &control,
            cwd.to_str().unwrap(),
            cwd.to_str().unwrap(),
            "reader.exe",
            &digest,
            &["resources/".into()],
            &selection,
            false,
            false,
            &[],
            None,
            &AtomicBool::new(false),
        )
    };
    let secret = child.join(".env");
    drop(private_dir::new_file(&secret).unwrap());
    assert_eq!(probe().err().as_deref(), Some("directory_scope_denied"));
    fs::remove_file(secret).unwrap();
    let alias = child.join("alias");
    fs::hard_link(root.join("outside-view"), &alias).unwrap();
    assert_eq!(probe().err().as_deref(), Some("project_store_invalid"));
    fs::remove_file(&alias).unwrap();
    for (name, value) in [("route", "runtime.txt"), ("runtime.txt", "selected")] {
        private_dir::new_file(&child.join(name))
            .unwrap()
            .write_all(value.as_bytes())
            .unwrap();
    }
    std::thread::scope(|scope| {
        let running = scope.spawn(probe);
        let start = Instant::now();
        while fs::read_dir(&control).unwrap().count() == 0 {
            assert!(start.elapsed() < Duration::from_secs(5));
            std::thread::sleep(Duration::from_millis(5));
        }
        // The journal is written only after the complete admitted set is pinned.
        drop(private_dir::new_file(&child.join(".env")).unwrap());
        fs::hard_link(root.join("outside-view"), &alias).unwrap();
        let result = running.join().unwrap().unwrap();
        assert_eq!(
            result.code,
            0,
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    });
    assert_eq!(fs::read_dir(&control).unwrap().count(), 0);
    private_dir::verify(&checked_file(&child, true, 0).unwrap(), true).unwrap();
    fs::remove_dir_all(parent).unwrap();
}

#[cfg(windows)]
#[test]
#[ignore = "requires an externally stopped guard on a disposable hosted runner"]
fn guard_disconnect_stops_tree() {
    use kite_process_sandbox::Streams;
    use std::io::Write;
    use std::sync::mpsc::sync_channel;
    assert_eq!(
        kite_windows_runner::network_guard::status(),
        kite_windows_runner::network_guard::ENABLED
    );
    let mut resources = prepare("offline", 4);
    let (tx, rx) = sync_channel(8);
    std::thread::scope(|scope| {
        scope.spawn(move || {
            let (_, bytes) = rx.recv_timeout(Duration::from_secs(10)).unwrap();
            assert_eq!(String::from_utf8(bytes).unwrap().trim(), "tree-ready");
            println!("KITE_TREE_RUNNING");
            std::io::stdout().flush().unwrap();
        });
        let result = resources.execute_stream(
            Invocation {
                scope: "offline",
                args: &["tree".into()],
                cwd: Path::new("."),
                env: &BTreeMap::new(),
                writable: false,
                children: Children::Inherit,
                network: Network::Offline,
                timeout: Duration::from_secs(25),
                cancel: &AtomicBool::new(false),
            },
            Streams {
                input: &[],
                output_limit: 1024,
                output: Some(tx),
            },
        );
        assert_eq!(result.unwrap_err(), "network_lease_lost");
    });
    resources.close().unwrap();
}

#[cfg(unix)]
#[allow(dead_code)]
#[path = "../../windows-sandbox-runner/src/proxy_channel.rs"]
mod proxy_channel;

// Exercise the same transport on a portable duplex pipe. A closed request
// half must not truncate a later response or leak it to another stream.
#[cfg(unix)]
#[test]
fn proxy_streams_have_independent_lifetimes() {
    use std::{
        io::{Read, Write},
        net::Shutdown,
        os::unix::net::UnixStream,
        thread,
    };
    let endpoint = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = endpoint.local_addr().unwrap().port();
    let (mut channel, host) = UnixStream::pair().unwrap();
    channel
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let worker =
        thread::spawn(move || proxy_channel::serve_host(host.try_clone().unwrap(), host, port));
    let mut receivers = Vec::new();
    for id in 1u8..=4 {
        channel.write_all(&[id, 0, 255, 255]).unwrap();
        receivers.push(endpoint.accept().unwrap().0);
        channel.write_all(&[id, 0, 1, 0, id, id, 0, 0, 0]).unwrap();
    }
    for (i, mut socket) in receivers.into_iter().enumerate().rev() {
        socket
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut bytes = Vec::new();
        socket.read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, [i as u8 + 1]);
        socket.write_all(&vec![bytes[0]; 17000]).unwrap();
    }
    let mut sizes = [0; 4];
    let mut done = 0;
    while done < 4 {
        let mut header = [0; 4];
        channel.read_exact(&mut header).unwrap();
        let size = u16::from_le_bytes([header[2], header[3]]) as usize;
        if size == 0 {
            done += 1;
            continue;
        }
        let mut body = vec![0; size];
        channel.read_exact(&mut body).unwrap();
        assert!(body.iter().all(|b| *b == header[0]));
        sizes[header[0] as usize - 1] += size;
    }
    assert_eq!(sizes, [17000; 4]);
    channel.shutdown(Shutdown::Both).unwrap();
    assert!(worker.join().unwrap().is_err());
}
