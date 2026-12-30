use super::*;
#[cfg(feature = "native-test")]
use std::{
    os::unix::{
        fs::{MetadataExt, OpenOptionsExt},
        process::CommandExt,
    },
    process::{Command, Stdio},
};
#[cfg(feature = "native-test")]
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
#[cfg(feature = "native-test")]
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
#[cfg(feature = "native-test")]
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
(deny network*)"#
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

#[cfg(feature = "native-test")]
pub fn identity(file: &File) -> Result<(u64, u64)> {
    let meta = file.metadata().map_err(ioerr)?;
    Ok((meta.dev() as u64, meta.ino()))
}
#[cfg(feature = "native-test")]
pub fn stamp(file: &File) -> Result<[i64; 4]> {
    let m = file.metadata().map_err(ioerr)?;
    Ok([m.mtime(), m.mtime_nsec(), m.ctime(), m.ctime_nsec()])
}

// The launchd guardian retains wait/reap ownership. Return the original root
// directly, without a wrapper process or an intermediate process group.
pub fn spawn_owned(
    executable: &str,
    args: &[String],
    cwd: &str,
    env: &[String],
    stdout: i32,
    stderr: i32,
) -> Result<i32> {
    use libc::*;
    use std::{
        ffi::CString,
        os::fd::{AsRawFd, FromRawFd, OwnedFd},
        ptr,
    };
    if !Path::new(executable).is_absolute()
        || !Path::new(cwd).is_absolute()
        || args.len() > 256
        || stdout < 3
        || stderr < 3
        || stdout == stderr
        || env
            .iter()
            .any(|v| v.split_once('=').is_none_or(|(key, _)| key.is_empty()))
    {
        return Err("darwin_owned_child_invalid_start".into());
    }
    let string = |value: &str| {
        CString::new(value).map_err(|_| "darwin_owned_child_invalid_start".to_owned())
    };
    let cwd = string(cwd)?;
    let argv = std::iter::once(executable)
        .chain(args.iter().map(String::as_str))
        .map(string)
        .collect::<Result<Vec<_>>>()?;
    let environment = env.iter().map(|s| string(s)).collect::<Result<Vec<_>>>()?;
    let vector = |items: &[CString]| {
        items
            .iter()
            .map(|s| s.as_ptr().cast_mut())
            .chain(std::iter::once(ptr::null_mut()))
            .collect::<Vec<_>>()
    };
    let words = vector(&argv);
    let vars = vector(&environment);
    let check = |code| {
        if code == 0 {
            Ok(())
        } else {
            Err(format!("darwin_owned_child_spawn:{code}"))
        }
    };
    // Only dup'ed pipe writers and /dev/null survive CLOEXEC_DEFAULT.
    const SETSID: i16 = 0x0400;
    unsafe {
        // A failing path-based child chdir can leave a short-lived process
        // even when posix_spawn returns ENOENT. Bind the directory once and
        // use that same descriptor in the child. O_SEARCH needs no read grant.
        let fd = open(cwd.as_ptr(), O_SEARCH | O_CLOEXEC);
        if fd < 0 {
            return Err(format!("darwin_owned_child_spawn:{}", *__error()));
        }
        let directory = OwnedFd::from_raw_fd(fd);
        let mut attr = ptr::null_mut();
        let mut actions = ptr::null_mut();
        check(posix_spawnattr_init(&mut attr))?;
        let result = (|| {
            check(posix_spawnattr_setflags(
                &mut attr,
                SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT as i16,
            ))?;
            check(posix_spawn_file_actions_init(&mut actions))?;
            let child = (|| {
                check(posix_spawn_file_actions_addfchdir_np(
                    &mut actions,
                    directory.as_raw_fd(),
                ))?;
                check(posix_spawn_file_actions_addopen(
                    &mut actions,
                    0,
                    c"/dev/null".as_ptr(),
                    O_RDONLY,
                    0,
                ))?;
                for (fd, target) in [(stdout, 1), (stderr, 2)] {
                    check(posix_spawn_file_actions_adddup2(&mut actions, fd, target))?;
                    check(posix_spawn_file_actions_addclose(&mut actions, fd))?;
                }
                let mut pid = 0;
                check(posix_spawn(
                    &mut pid,
                    argv[0].as_ptr(),
                    &actions,
                    &attr,
                    words.as_ptr(),
                    vars.as_ptr(),
                ))?;
                Ok(pid)
            })();
            posix_spawn_file_actions_destroy(&mut actions);
            child
        })();
        posix_spawnattr_destroy(&mut attr);
        result
    }
}
