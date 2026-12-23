use super::*;
use std::{
    os::unix::{
        fs::{MetadataExt, OpenOptionsExt},
        process::CommandExt,
    },
    process::{Command, Stdio},
};
pub fn pin(path: &Path, dir: bool) -> Result<File> {
    let file = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(ioerr)?;
    let m = file.metadata().map_err(ioerr)?;
    if m.uid() != unsafe { libc::geteuid() }
        || if dir {
            !m.is_dir()
        } else {
            !m.is_file() || m.nlink() != 1
        }
    {
        return Err("invalid_resource".into());
    }
    Ok(file)
}
fn literal(path: &Path) -> Result<String> {
    let name = path.to_str().ok_or("path_encoding")?;
    if name.chars().any(char::is_control) {
        return Err("path_encoding".into());
    }
    Ok(format!(
        "\"{}\"",
        name.replace('\\', "\\\\").replace('"', "\\\"")
    ))
}
pub fn run(
    exe: &Path,
    data: &Path,
    cwd: &Path,
    env: &BTreeMap<String, String>,
    req: &Invocation,
    pipes: streams::Pipes,
    stop: &AtomicBool,
    stats: &mut Stages,
) -> Result<(Outcome, Duration, Duration)> {
    let start = Instant::now();
    let mut metadata = String::new();
    for path in [exe, data, cwd] {
        for part in path.ancestors().skip(1) {
            metadata.push_str(&format!("(literal {}) ", literal(part)?));
        }
    }
    let image = literal(exe)?;
    let resources = kite_process_policy::directory_filters(&[data
        .to_str()
        .ok_or("path_encoding")?
        .to_owned()])?;
    let work = literal(cwd)?;
    let fork = if req.children == Children::Inherit {
        "(allow process-fork)"
    } else {
        "(deny process-fork)"
    };
    let writes = if req.writable {
        format!("(allow file-write* (subpath {work}))")
    } else {
        String::new()
    };
    let outbound = match req.network {
        Network::HostTcp(endpoint) => kite_process_policy::proxy_rule(
            endpoint
                .listener()
                .local_addr()
                .map_err(ioerr)?
                .port()
                .into(),
        )?,
        _ => String::new(),
    };
    let policy = format!(
        r#"(version 1)
(import "system.sb")
(deny default)
(allow process-exec (literal {image}))
{fork}
(allow signal (target same-sandbox))
(allow sysctl-read)
(allow file-read-metadata {metadata})
(allow file-read* (subpath "/System") (subpath "/usr/lib") (literal {image}) {resources} (subpath {work}) (literal "/dev/null"))
(allow file-map-executable (subpath "/System") (subpath "/usr/lib") (literal {image}))
{writes}
(deny network*)
{outbound}"#
    );
    if req.cancel.load(Ordering::Acquire) || stop.load(Ordering::Acquire) {
        return Err("cancelled_before_spawn".into());
    }
    let creating = Instant::now();
    let mut child = Command::new("/usr/bin/sandbox-exec")
        .args(["-p", &policy])
        .arg(exe)
        .args(req.args)
        .current_dir(cwd)
        .env_clear()
        .envs(env)
        .stdin(Stdio::from(pipes.stdin))
        .stdout(Stdio::from(pipes.stdout))
        .stderr(Stdio::from(pipes.stderr))
        .process_group(0)
        .spawn()
        .map_err(ioerr)?;
    stats.create = creating.elapsed();
    let spawn = start.elapsed();
    let running = Instant::now();
    let group = -(child.id() as i32);
    let outcome = loop {
        if req.cancel.load(Ordering::Acquire) || stop.load(Ordering::Acquire) {
            break Ok(Outcome::Cancelled);
        }
        if start.elapsed() >= req.timeout {
            break Ok(Outcome::TimedOut);
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                break status
                    .code()
                    .map(Outcome::Exit)
                    .ok_or("guest_signal".to_string())
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(2)),
            Err(e) => break Err(ioerr(e)),
        }
    };
    stats.run = running.elapsed();
    let cleanup = Instant::now();
    unsafe {
        libc::kill(group, libc::SIGKILL);
    }
    child.wait().map_err(ioerr)?;
    loop {
        if unsafe { libc::kill(group, 0) } < 0
            && io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
        {
            break;
        }
        if cleanup.elapsed() > Duration::from_secs(3) {
            return Err("group_stop_unknown".into());
        }
        std::thread::sleep(Duration::from_millis(3));
    }
    stats.stop = cleanup.elapsed();
    Ok((outcome?, spawn, cleanup.elapsed()))
}

pub fn identity(file: &File) -> Result<(u64, u64)> {
    let meta = file.metadata().map_err(ioerr)?;
    Ok((meta.dev() as u64, meta.ino()))
}
pub fn stamp(file: &File) -> Result<[i64; 4]> {
    let m = file.metadata().map_err(ioerr)?;
    Ok([m.mtime(), m.mtime_nsec(), m.ctime(), m.ctime_nsec()])
}
