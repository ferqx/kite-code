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
    let mode = args[1].as_str();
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
