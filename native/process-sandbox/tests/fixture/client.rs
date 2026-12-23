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
    if mode == "view" {
        if env::var_os("KITE_RESOURCE_ROOT").is_some()
            || fs::write("route", b"bad").is_ok()
            || fs::write("extra", b"bad").is_ok()
        {
            exit(37);
        }
        let key = fs::read_to_string("route").unwrap();
        print!(
            "{}",
            fs::read_to_string(PathBuf::from("items").join(key)).unwrap()
        );
        return;
    }
    if mode == "cwd" {
        let leaf = fs::read_to_string("route").unwrap();
        if fs::read_to_string(&leaf).unwrap() != "late"
            || fs::write(&leaf, "bad").is_ok()
            || fs::read("outside-link").is_ok()
        {
            exit(35)
        }
        return;
    }
    if mode == "in-place" {
        use std::io::Write;
        fs::OpenOptions::new()
            .write(true)
            .open("result.bin")
            .unwrap()
            .write_all(b"ok")
            .unwrap();
        return;
    }
    if mode == "untouched" {
        return;
    }
    if mode == "publish" || mode == "failed-output" {
        fs::write("result.bin", b"ok").unwrap();
        if mode == "failed-output" {
            exit(18)
        }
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
    if mode == "host-tcp" {
        use std::io::Write;
        use std::net::{TcpStream, UdpSocket};
        TcpStream::connect(&args[2])
            .unwrap()
            .write_all(b"selected")
            .unwrap();
        if TcpStream::connect(&args[3]).is_ok()
            || TcpListener::bind(("127.0.0.1", 0)).is_ok()
            || UdpSocket::bind(("127.0.0.1", 0))
                .and_then(|socket| socket.send_to(b"bad", &args[2]))
                .is_ok()
        {
            exit(29)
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
