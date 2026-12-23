//! Host-only process execution. A grant is supplied by an authorized owner,
//! never parsed from a guest request or a shell command.
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
#[cfg(target_os = "macos")]
#[path = "mac.rs"]
mod backend;
#[cfg(windows)]
#[path = "windows.rs"]
mod backend;

mod directory;
#[cfg(windows)]
pub mod system_image;
pub use directory::ReadDirectory;
mod streams;
pub use streams::{Chunk, Stream, Streams};
pub type Result<T> = std::result::Result<T, String>;
/// The host owns this socket until every borrowing invocation has stopped.
/// A Seatbelt rule authorizes a localhost TCP port, not an authenticated peer.
pub struct HostTcp {
    scope: String,
    listener: std::net::TcpListener,
}
impl HostTcp {
    pub fn bind(scope: &str) -> Result<Self> {
        if scope.is_empty() || !cfg!(target_os = "macos") {
            return Err("network_unavailable".into());
        }
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).map_err(ioerr)?;
        let address = listener.local_addr().map_err(ioerr)?;
        kite_process_policy::loopback_endpoint(&address.ip().to_string(), address.port().into())?;
        Ok(Self {
            scope: scope.into(),
            listener,
        })
    }
    pub fn listener(&self) -> &std::net::TcpListener {
        &self.listener
    }
}
#[derive(Clone, Copy)]
pub enum Network<'a> {
    /// Isolate communication. Does not promise that local bind() fails.
    Offline,
    /// Also require the OS to reject creation of a TCP listener.
    DenyListen,
    ManagedLoopback,
    HostTcp(&'a HostTcp),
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
    pub network: Network<'a>,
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
#[derive(Debug)]
pub struct Receipt {
    pub outcome: Outcome,
    pub verified: Counts,
    pub stages: Stages,
    pub elapsed: Duration,
    pub spawn: Duration,
    pub cleanup: Duration,
}
pub(crate) fn nonce() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).map_err(|_| "random_unavailable")?;
    Ok(format!("{:032x}", u128::from_le_bytes(bytes)))
}
fn ioerr(e: io::Error) -> String {
    format!("resource_io:{:?}", e.kind())
}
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
fn relative(name: &str) -> bool {
    name.len() <= 2048 && name.split('/').count() <= 32 && name.split('/').all(component)
}

fn directories(root: &Path, path: &Path) -> Result<()> {
    #[cfg(windows)]
    {
        kite_windows_runner::private_dir::directories(root, path)
    }
    #[cfg(unix)]
    {
        let _ = root;
        fs::create_dir_all(path).map_err(ioerr)
    }
}
struct PrivateDir(PathBuf);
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
impl Drop for PrivateDir {
    fn drop(&mut self) {
        if !self.0.as_os_str().is_empty() {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

/// Snapshot of a complete, preauthorized set. A single mutable borrow
/// excludes simultaneous ACL changes and reuse across live guests.
pub struct Resources {
    #[cfg(windows)]
    seals: BTreeMap<PathBuf, File>,
    #[cfg(unix)]
    stamps: BTreeMap<PathBuf, [i64; 4]>,
    identities: BTreeMap<PathBuf, (u64, u64)>,
    root: PrivateDir,
    scope: String,
    exe: PathBuf,
    entries: BTreeMap<PathBuf, Vec<u8>>,
    poisoned: bool,
    pub prepared: Counts,
}
#[derive(Clone, Copy)]
enum WorkingDirectory<'a> {
    Private,
    Original(&'a ReadDirectory),
    Snapshot,
}
impl Resources {
    pub fn prepare(
        scope: &str,
        program: &str,
        image: Vec<u8>,
        data: impl IntoIterator<Item = (String, Vec<u8>)>,
    ) -> Result<Self> {
        Self::prepare_cancellable(scope, program, image, data, &AtomicBool::new(false))
    }
    pub fn prepare_cancellable(
        scope: &str,
        program: &str,
        image: Vec<u8>,
        data: impl IntoIterator<Item = (String, Vec<u8>)>,
        cancel: &AtomicBool,
    ) -> Result<Self> {
        #[cfg(windows)]
        kite_windows_runner::baseline::require_windows_10_22h2_or_later()?;
        if cancel.load(Ordering::Acquire) {
            return Err("cancelled_before_prepare".into());
        }
        if scope.is_empty()
            || !component(program)
            || image.is_empty()
            || image.len() > 256 * 1024 * 1024
        {
            return Err("invalid_grant".into());
        }
        let root = PrivateDir::new()?;
        let exe = root.0.join("bin").join(program);
        let mut entries = BTreeMap::new();
        let mut identities = BTreeMap::new();
        let mut prepared = Counts::default();
        directories(&root.0, &root.0.join("resources"))?;
        let mut created = std::collections::HashSet::new();
        let mut insert = |path: PathBuf, bytes: Vec<u8>| -> Result<()> {
            if cancel.load(Ordering::Acquire) {
                return Err("cancelled_during_prepare".into());
            }
            prepared.bytes += bytes.len() as u64;
            prepared.files += 1;
            if prepared.files > 12001 || prepared.bytes > 384 * 1024 * 1024 {
                return Err("resource_limit".into());
            }
            let parent = path.parent().unwrap();
            if created.insert(parent.to_path_buf()) {
                directories(&root.0, parent)?;
            }
            #[cfg(windows)]
            let mut file = kite_windows_runner::private_dir::new_file(&path)?;
            #[cfg(unix)]
            let mut file = File::create_new(&path).map_err(ioerr)?;
            for chunk in bytes.chunks(65536) {
                if cancel.load(Ordering::Acquire) {
                    return Err("cancelled_during_prepare".into());
                }
                file.write_all(chunk).map_err(ioerr)?;
            }
            identities.insert(path.clone(), backend::identity(&file)?);
            drop(file);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(
                    &path,
                    fs::Permissions::from_mode(if path == exe { 0o500 } else { 0o400 }),
                )
                .map_err(ioerr)?;
            }
            entries.insert(path, bytes);
            Ok(())
        };
        insert(exe.clone(), image)?;
        for (name, bytes) in data {
            if !relative(&name) {
                return Err("invalid_resource_path".into());
            }
            insert(root.0.join("resources").join(name), bytes)?;
        }
        if cancel.load(Ordering::Acquire) {
            return Err("cancelled_during_prepare".into());
        }
        Ok(Self {
            #[cfg(windows)]
            seals: BTreeMap::new(),
            #[cfg(unix)]
            stamps: BTreeMap::new(),
            identities,
            root,
            scope: scope.to_owned(),
            exe,
            entries,
            poisoned: false,
            prepared,
        })
    }
    pub fn close(self) -> Result<()> {
        #[cfg(windows)]
        drop(self.seals);
        self.root.close()
    }
    fn check(&mut self, request: &Invocation, stats: &mut Stages) -> Result<(Counts, Vec<File>)> {
        let mut totals = Counts::default();
        #[allow(unused_mut)]
        let mut pins = Vec::new();
        let mut pending = vec![self.root.0.clone()];
        let mut chunk = [0u8; 65536];
        while let Some(dir) = pending.pop() {
            let pin = backend::pin(&dir, true)?;
            #[cfg(windows)]
            if dir == self.root.0 {
                kite_windows_runner::private_dir::verify(&pin, true)?;
            }
            stats.pinned_peak = stats.pinned_peak.max(pins.len() + 1);
            #[cfg(windows)]
            pins.push(pin);
            #[cfg(unix)]
            drop(pin);
            for child in fs::read_dir(dir).map_err(ioerr)? {
                if request.cancel.load(Ordering::Acquire) {
                    return Err("cancelled_before_spawn".into());
                }
                let child = child.map_err(ioerr)?;
                let path = child.path();
                if child.file_type().map_err(ioerr)?.is_dir() {
                    if !self
                        .entries
                        .range(path.clone()..)
                        .next()
                        .is_some_and(|(p, _)| p.starts_with(&path))
                        && path != self.root.0.join("resources")
                    {
                        return Err("unexpected_directory".into());
                    }
                    pending.push(path);
                } else {
                    let bytes = self.entries.get(&path).ok_or("unexpected_file")?;
                    #[cfg(windows)]
                    let (mut file, length, identity) = {
                        let record = kite_windows_runner::resource_handle::inspect(
                            &path,
                            false,
                            384 * 1024 * 1024,
                        )?;
                        (record.file, record.length, record.identity)
                    };
                    #[cfg(unix)]
                    let (mut file, length, identity) = {
                        let file = backend::pin(&path, false)?;
                        let length = file.metadata().map_err(ioerr)?.len();
                        let id = backend::identity(&file)?;
                        (file, length, id)
                    };
                    if length != bytes.len() as u64 {
                        return Err("size_changed".into());
                    }
                    if self.identities.get(&path) != Some(&identity) {
                        return Err("resource_replaced".into());
                    }
                    stats.same_identity += 1;
                    totals.files += 1;
                    totals.bytes += bytes.len() as u64;
                    #[cfg(windows)]
                    {
                        stats.pinned_peak =
                            stats.pinned_peak.max(pins.len() + self.seals.len() + 1);
                        if self.seals.contains_key(&path) {
                            continue;
                        }
                    }
                    #[cfg(unix)]
                    let before = backend::stamp(&file)?;
                    #[cfg(unix)]
                    if path != self.exe && self.stamps.get(&path) == Some(&before) {
                        continue;
                    }
                    stats.resources_read.files += 1;
                    for part in bytes.chunks(chunk.len()) {
                        if request.cancel.load(Ordering::Acquire) {
                            return Err("cancelled_before_spawn".into());
                        }
                        file.read_exact(&mut chunk[..part.len()]).map_err(ioerr)?;
                        stats.resources_read.bytes += part.len() as u64;
                        if part != &chunk[..part.len()] {
                            return Err("content_changed".into());
                        }
                    }
                    #[cfg(unix)]
                    {
                        if before != backend::stamp(&file)? {
                            return Err("resource_changed".into());
                        }
                        self.stamps.insert(path, before);
                    }
                    #[cfg(windows)]
                    {
                        if path != self.exe && self.seals.len() < 2048 {
                            self.seals.insert(path, file);
                        } else {
                            pins.push(file);
                        }
                    }
                }
            }
        }
        if totals.files != self.entries.len() {
            return Err("missing_resource".into());
        }
        Ok((totals, pins))
    }
    pub fn execute(&mut self, req: Invocation) -> Result<Receipt> {
        self.execute_stream(
            req,
            Streams {
                input: &[],
                output_limit: 1024 * 1024,
                output: None,
            },
        )
    }
    pub fn execute_stream(&mut self, req: Invocation, streams: Streams) -> Result<Receipt> {
        self.invoke(req, streams, WorkingDirectory::Private, None)
            .map(|v| v.0)
    }
    /// Present the authorized snapshot as a normal read-only working directory.
    /// Neither the caller's source path nor an adapter variable is exposed.
    pub fn execute_view(&mut self, req: Invocation, streams: Streams) -> Result<Receipt> {
        self.invoke(req, streams, WorkingDirectory::Snapshot, None)
            .map(|v| v.0)
    }
    pub fn execute_in(
        &mut self,
        req: Invocation,
        streams: Streams,
        grant: &ReadDirectory,
    ) -> Result<Receipt> {
        self.invoke(req, streams, WorkingDirectory::Original(grant), None)
            .map(|v| v.0)
    }
    /// Return a single confirmed ordinary file to the host. Never write to an
    /// external path, follow a link, or return data from an unsuccessful job.
    pub fn execute_output(
        &mut self,
        req: Invocation,
        streams: Streams,
        leaf: &str,
    ) -> Result<(Receipt, Option<Vec<u8>>)> {
        if !req.writable || !component(leaf) || req.children != Children::Deny {
            return Err("output_scope_denied".into());
        }
        self.invoke(req, streams, WorkingDirectory::Private, Some(leaf))
    }
    fn invoke(
        &mut self,
        req: Invocation,
        streams: Streams,
        directory: WorkingDirectory,
        leaf: Option<&str>,
    ) -> Result<(Receipt, Option<Vec<u8>>)> {
        #[cfg(windows)]
        kite_windows_runner::baseline::require_windows_10_22h2_or_later()?;
        let start = Instant::now();
        if self.poisoned || req.scope != self.scope {
            return Err("scope_denied".into());
        }
        match req.network {
            Network::Offline => (),
            Network::DenyListen if cfg!(target_os = "macos") => (),
            Network::HostTcp(endpoint)
                if cfg!(target_os = "macos") && endpoint.scope == req.scope =>
            {
                ()
            }
            _ => return Err("network_unavailable".into()),
        }
        if req.timeout.is_zero()
            || req.timeout > Duration::from_secs(300)
            || req.args.iter().any(|a| a.contains('\0'))
            || req.env.iter().any(|(k, v)| {
                !k.starts_with("KITE_INPUT_")
                    || !k
                        .bytes()
                        .all(|b| b.is_ascii_uppercase() || b == b'_' || b.is_ascii_digit())
                    || v.contains('\0')
            })
        {
            return Err("invalid_process".into());
        }
        if req.cancel.load(Ordering::Acquire) {
            return Err("cancelled_before_spawn".into());
        }
        streams.validate()?;
        let wd = req.cwd.to_str().ok_or("invalid_cwd")?;
        if wd != "." && !relative(wd) {
            return Err("invalid_cwd".into());
        }
        let data = self.root.0.join("resources");
        let work = if matches!(directory, WorkingDirectory::Private) {
            Some(PrivateDir::new()?)
        } else {
            if wd != "." || req.writable {
                return Err("directory_scope_denied".into());
            }
            None
        };
        let cwd = match directory {
            WorkingDirectory::Private => {
                let root = &work.as_ref().unwrap().0;
                let cwd = if wd == "." {
                    root.clone()
                } else {
                    root.join(wd)
                };
                directories(root, &cwd)?;
                cwd
            }
            WorkingDirectory::Original(grant) => grant.check(req.scope)?.to_owned(),
            WorkingDirectory::Snapshot => data.clone(),
        };
        let output = leaf
            .map(|name| directory::OutputSlot::create(&cwd, name))
            .transpose()?;
        self.poisoned = true;
        let mut stats = Stages::default();
        let check = Instant::now();
        let (verified, _pins) = match self.check(&req, &mut stats) {
            Ok(checked) => checked,
            Err(error) => {
                if let Some(work) = work {
                    work.close()?;
                }
                if error == "cancelled_before_spawn" {
                    self.poisoned = false;
                }
                return Err(error);
            }
        };
        stats.verify = check.elapsed();
        let mut env = req.env.clone();
        if matches!(directory, WorkingDirectory::Private) {
            env.insert(
                "KITE_RESOURCE_ROOT".into(),
                data.to_str().ok_or("path_encoding")?.into(),
            );
        }
        let mut reusable = true;
        let result = streams.run(
            |pipes, stop| {
                if let WorkingDirectory::Original(grant) = directory {
                    grant.check(req.scope)?;
                }
                backend::run(&self.exe, &data, &cwd, &env, &req, pipes, stop, &mut stats)
            },
            &mut reusable,
        );
        let published = if let (Ok((Outcome::Exit(0), _, _)), Some(slot)) = (&result, output) {
            slot.collect(req.cancel).map(Some)
        } else {
            Ok(None)
        };
        let before = Instant::now();
        if let Some(work) = work {
            work.close()?;
        }
        self.poisoned = !reusable;
        let (outcome, spawn, cleanup) = result?;
        Ok((
            Receipt {
                outcome,
                verified,
                stages: stats,
                elapsed: start.elapsed(),
                spawn,
                cleanup: cleanup + before.elapsed(),
            },
            published?,
        ))
    }
}
