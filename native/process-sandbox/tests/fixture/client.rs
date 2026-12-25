// Independent native consumer. No Kite library, manifest or language adapter.
use std::{
    env, fs,
    net::TcpListener,
    path::PathBuf,
    process::{exit, Command},
    time::Duration,
};
fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() == 1 {
        let current = env::current_dir().unwrap();
        let leaf = fs::read_to_string("route").unwrap();
        let data = fs::read_to_string(leaf).unwrap();
        if fs::read("missing.bin").is_ok()
            || fs::read("../outside-view").is_ok()
            || fs::write("route", "changed").is_ok()
            || fs::write("unexpected", "changed").is_ok()
            || Command::new(env::current_exe().unwrap())
                .arg("child")
                .status()
                .is_ok()
        {
            exit(42)
        }
        println!("{}|{}", current.display(), data);
        return;
    }
    let mode = args[1].as_str();
    #[cfg(windows)]
    if mode == "live/" {
        let root = PathBuf::from(mode);
        let listing = fs::read_dir(&root)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect::<Vec<_>>();
        assert!(listing.iter().any(|s| s == "replaced"));
        assert!(!listing
            .iter()
            .any(|s| s == ".env" || s == "secret.txt" || s == "link"));
        let leaf = fs::read_to_string(root.join("route")).unwrap();
        let start = std::time::Instant::now();
        let data = loop {
            if let Ok(data) = fs::read(root.join(&leaf)) {
                break data;
            }
            assert!(
                start.elapsed() < Duration::from_secs(6),
                "missing live input"
            );
            std::thread::sleep(Duration::from_millis(25));
        };
        assert_eq!(data, b"added");
        for name in [
            "replaced",
            "link",
            ".env",
            "secret.txt",
            "late-link",
            "../unselected",
        ] {
            assert!(fs::read(root.join(name)).is_err(), "exposed {name}");
        }
        assert!(fs::write(root.join("another"), "blocked").is_err());
        assert!(fs::write(root.join("route"), "blocked").is_err());
        let chunk = fs::read(root.join("large.bin")).unwrap();
        assert_eq!(chunk, vec![77u8; 2 * 1024 * 1024 + 13]);
        let refreshed = fs::read_dir(root.join("nested"))
            .unwrap()
            .any(|e| e.unwrap().file_name() == "运行时 data.txt");
        assert!(refreshed);
        println!(
            "listed {} entries, read {} bytes",
            listing.len(),
            chunk.len()
        );
        return;
    }
    #[cfg(windows)]
    if mode == "assets/" {
        let root = PathBuf::from(mode);
        let leaf = fs::read_to_string(root.join("route")).unwrap();
        assert_eq!(fs::read(root.join(leaf)).unwrap(), b"selected");
        assert!(fs::read("large/group/existing.txt").is_err());
        assert!(fs::write(root.join("another"), "blocked").is_err());
        println!("selected");
        return;
    }
    #[cfg(windows)]
    if mode == "outbound" || mode == "private" {
        // No Kite API or argument adaptation. Use the installed HTTPS client
        // and let it discover HTTPS_PROXY from its environment.
        let public = mode == "outbound";
        let probe = || {
            let response = Command::new(
                PathBuf::from(env::var_os("SystemRoot").unwrap()).join("System32/curl.exe"),
            )
            .stdin(std::process::Stdio::inherit())
            .args([
                "--disable",
                "--silent",
                "--head",
                "--max-time",
                "6",
                "--write-out",
                "\n%{http_connect}",
                if public {
                    "https://github.com/"
                } else {
                    "https://localhost:443/"
                },
            ])
            .output()
            .unwrap();
            let status = String::from_utf8_lossy(&response.stdout);
            let code = status.lines().last().unwrap_or("");
            if code != if public { "200" } else { "403" } {
                eprintln!(
                    "unexpected CONNECT status {:?}, curl {:?}",
                    code,
                    response.status.code()
                );
                exit(45)
            }
        };
        std::thread::scope(|scope| {
            let second = scope.spawn(probe);
            probe();
            second.join().unwrap();
        });
        println!("CONNECT {}", if public { "200" } else { "403" });

        return;
    }
    if mode == "resources/" {
        let dir = PathBuf::from("resources/nested");
        // Enumeration is permitted; new objects must not inherit read access.
        let start = std::time::Instant::now();
        while !fs::read_dir(&dir)
            .unwrap()
            .any(|e| e.unwrap().file_name() == "alias")
        {
            assert!(start.elapsed() < Duration::from_secs(5));
            std::thread::sleep(Duration::from_millis(10));
        }
        for leaf in [".env", "alias"] {
            assert_eq!(
                fs::read(dir.join(leaf)).unwrap_err().kind(),
                std::io::ErrorKind::PermissionDenied
            );
        }
        let route = fs::read_to_string(dir.join("route")).unwrap();
        assert_eq!(fs::read_to_string(dir.join(route)).unwrap(), "selected");
        return;
    }
    if mode == "assets" {
        // Inherit the Job pipes. Opening a new NUL device is a separate permission.
        use std::io::Read;
        let service = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let mut worker = Command::new(env::current_exe().unwrap())
            .arg("read-selected")
            .args(&args[2..])
            .arg(service.local_addr().unwrap().to_string())
            .spawn()
            .unwrap();
        let (mut peer, _) = service.accept().unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        let mut reply = String::new();
        peer.read_to_string(&mut reply).unwrap();
        let status = worker.wait().unwrap();
        if !status.success() {
            exit(43)
        }
        println!("{reply}");
        return;
    }
    if mode == "read-selected" {
        let dir = PathBuf::from("assets");
        let route = fs::read_to_string(dir.join("route")).unwrap();
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            #[link(name = "kernel32")]
            extern "system" {
                fn LoadLibraryW(path: *const u16) -> *mut std::ffi::c_void;
                fn GetModuleFileNameW(
                    module: *mut std::ffi::c_void,
                    path: *mut u16,
                    size: u32,
                ) -> u32;
                fn FreeLibrary(module: *mut std::ffi::c_void) -> i32;
            }
            let path = env::current_dir().unwrap().join(args[3].replace('/', "\\"));
            let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
            unsafe {
                let handle = LoadLibraryW(wide.as_ptr());
                assert!(!handle.is_null(), "{}", std::io::Error::last_os_error());
                let mut actual = vec![0u16; 32768];
                let n = GetModuleFileNameW(handle, actual.as_mut_ptr(), actual.len() as u32);
                assert_eq!(&actual[..n as usize], &wide[..wide.len() - 1]);
                assert_ne!(FreeLibrary(handle), 0);
            }
        }
        let selected = PathBuf::from(&args[2]);
        if fs::read(selected.with_file_name("sibling-1")).is_ok()
            || fs::read("outside-view").is_ok()
            || fs::write(dir.join("route"), "changed").is_ok()
            || fs::write("unexpected", "changed").is_ok()
        {
            exit(44)
        }
        use std::io::Write;
        let mut peer =
            std::net::TcpStream::connect_timeout(&args[4].parse().unwrap(), Duration::from_secs(2))
                .unwrap();
        write!(
            peer,
            "{}|{}|{}",
            env::current_dir().unwrap().display(),
            fs::read_to_string(selected).unwrap(),
            fs::read_to_string(dir.join(route)).unwrap()
        )
        .unwrap();
        return;
    }
    if mode == "streams" {
        use std::io::{Read, Write};
        let mut bytes = Vec::new();
        std::io::stdin().read_to_end(&mut bytes).unwrap();
        std::io::stderr().write_all(b"notice").unwrap();
        std::io::stdout().write_all(&bytes).unwrap();
        return;
    }
    if mode == "child" {
        exit(17)
    }
    if mode == "sleep" {
        std::thread::sleep(Duration::from_secs(60));
        return;
    }
    if mode == "fork" || mode == "only" {
        let launched = Command::new(env::current_exe().unwrap())
            .arg("child")
            .status()
            .is_ok_and(|s| s.code() == Some(17));
        if launched != (mode == "fork") {
            exit(21)
        }
        return;
    }
    if mode == "network" {
        let host = args[2].parse().unwrap();
        if std::net::TcpStream::connect_timeout(&host, Duration::from_millis(600)).is_ok() {
            exit(23)
        }
        if let Ok(server) = TcpListener::bind(&args[3]) {
            server.set_nonblocking(true).unwrap();
            let start = std::time::Instant::now();
            while start.elapsed() < Duration::from_millis(500) {
                if server.accept().is_ok() {
                    exit(24)
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        return;
    }
    if mode == "listen" {
        if TcpListener::bind(("127.0.0.1", 0)).is_ok() {
            exit(22)
        }
        return;
    }
    if mode == "tree" {
        let mut child = Command::new(env::current_exe().unwrap())
            .arg("sleep")
            .spawn()
            .unwrap();
        println!("tree-ready");
        child.wait().unwrap();
        return;
    }
    let root = PathBuf::from(env::var_os("KITE_RESOURCE_ROOT").unwrap());
    let key = fs::read_to_string(root.join("route")).unwrap();
    let result = fs::read_to_string(root.join("items").join(key)).unwrap();
    if result != env::var("KITE_INPUT_EXPECTED").unwrap() || args[2] != "arg with spaces" {
        exit(31)
    }
    if mode == "baseline" {
        return;
    }
    if fs::write("out", b"ok").is_ok() != (mode == "write") {
        exit(32)
    }
    if fs::write(root.join("route"), b"bad").is_ok() {
        exit(33)
    }
    if fs::read(&args[3]).is_ok() || fs::write(&args[3], b"bad").is_ok() {
        exit(34)
    }
}
