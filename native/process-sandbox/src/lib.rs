//! Host-only process execution. A grant is supplied by an authorized owner,
//! never parsed from a guest request or a shell command.
use std::{collections::BTreeMap, path::Path, sync::atomic::AtomicBool, time::Duration};
#[cfg(any(windows, feature = "native-test"))]
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::PathBuf,
    sync::atomic::Ordering,
    time::Instant,
};
#[cfg(target_os = "macos")]
#[path = "mac.rs"]
mod backend;
#[cfg(windows)]
#[path = "windows.rs"]
mod backend;

#[cfg(target_os = "macos")]
pub use backend::spawn_owned;
#[cfg(windows)]
mod projection;
#[cfg(any(windows, feature = "native-test"))]
mod streams;
#[cfg(windows)]
pub mod system_image;
#[cfg(windows)]
mod tunnel;
#[cfg(windows)]
pub use kite_windows_runner::network_guard::{
    check_service as check_guard, sandbox_enabled, status as guard_status,
};
#[cfg(any(windows, feature = "native-test"))]
pub use streams::{Chunk, Stream, Streams};
pub type Result<T> = std::result::Result<T, String>;
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Network {
    /// Isolate communication. Does not promise that local bind() fails.
    Offline,
    /// Also require the OS to reject creation of a TCP listener.
    DenyListen,
    ManagedLoopback,
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Children {
    Deny,
    Inherit,
}
pub struct Invocation<'a> {
    pub scope: &'a str,
    pub args: &'a [String],
    pub cwd: &'a Path,
    pub env: &'a BTreeMap<String, String>,
    pub writable: bool,
    pub network: Network,
    pub children: Children,
    pub timeout: Duration,
    pub cancel: &'a AtomicBool,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Exit(i32),
    Cancelled,
    TimedOut,
}
#[derive(Default, Debug)]
pub struct Counts {
    pub files: usize,
    pub bytes: u64,
}
#[derive(Default, Debug)]
pub struct Stages {
    pub network_guard: bool,
    pub verify: Duration,
    pub profile: Duration,
    pub grant: Duration,
    pub create: Duration,
    pub run: Duration,
    pub stop: Duration,
    pub revoke: Duration,
    pub remove_profile: Duration,
    pub resources_read: Counts,
    pub pinned_peak: usize,
    pub same_identity: usize,
}
#[cfg(feature = "native-test")]
#[derive(Debug)]
pub struct Receipt {
    pub outcome: Outcome,
    pub verified: Counts,
    pub stages: Stages,
    pub elapsed: Duration,
    pub spawn: Duration,
    pub cleanup: Duration,
}
#[cfg(any(windows, feature = "native-test"))]
pub(crate) fn nonce() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).map_err(|_| "random_unavailable")?;
    Ok(format!("{:032x}", u128::from_le_bytes(bytes)))
}
#[cfg(any(windows, feature = "native-test"))]
fn ioerr(e: io::Error) -> String {
    format!("resource_io:{:?}", e.kind())
}
#[cfg(any(windows, feature = "native-test"))]
fn component(s: &str) -> bool {
    !s.is_empty()
        && !s.ends_with(['.', ' '])
        && !s.starts_with('.')
        && s.len() <= 180
        && !s.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        && !s.chars().any(char::is_control)
        && !matches!(
            s.split('.').next().unwrap().to_ascii_uppercase().as_str(),
            "CON"
                | "AUX"
                | "PRN"
                | "NUL"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
        )
}
#[cfg(any(windows, feature = "native-test"))]
struct PrivateDir(PathBuf);
#[cfg(any(windows, feature = "native-test"))]
impl PrivateDir {
    fn new() -> Result<Self> {
        let path = std::env::temp_dir()
            .canonicalize()
            .map_err(ioerr)?
            .join(format!("kite-process-{}", nonce()?));
        #[cfg(unix)]
        let mut builder = fs::DirBuilder::new();
        #[cfg(windows)]
        kite_windows_runner::private_dir::create(&path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        #[cfg(unix)]
        builder.create(&path).map_err(ioerr)?;
        Ok(Self(path))
    }
    fn close(mut self) -> Result<()> {
        fs::remove_dir_all(&self.0).map_err(ioerr)?;
        self.0.clear();
        Ok(())
    }
}
#[cfg(any(windows, feature = "native-test"))]
impl Drop for PrivateDir {
    fn drop(&mut self) {
        if !self.0.as_os_str().is_empty() {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

#[cfg(feature = "native-test")]
#[path = "../tests/fixture/snapshot.rs"]
mod snapshot;
#[cfg(feature = "native-test")]
pub use snapshot::Resources;
