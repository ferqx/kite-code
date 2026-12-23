use super::*;
use kite_windows_runner::{
    appcontainer_profile::{
        strict_profile_plan, StrictAppContainerAclLease, StrictAppContainerNetwork,
        TransientStrictAppContainerProfile,
    },
    job, quote_argument,
    resource_handle::checked_file,
    restricted_token,
};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows::Win32::{
    Foundation::{SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, WAIT_OBJECT_0},
    System::Threading::WaitForSingleObject,
};
pub fn pin(path: &Path, dir: bool) -> Result<File> {
    checked_file(path, dir, 384 * 1024 * 1024)
}
fn path(p: &Path) -> Result<&str> {
    p.to_str().ok_or_else(|| "path_encoding".into())
}
fn stdio() -> Result<File> {
    let f = File::options()
        .read(true)
        .write(true)
        .open("NUL")
        .map_err(ioerr)?;
    unsafe {
        SetHandleInformation(
            HANDLE(f.as_raw_handle()),
            HANDLE_FLAG_INHERIT.0,
            HANDLE_FLAG_INHERIT,
        )
    }
    .map_err(|_| "stdio_inherit")?;
    Ok(f)
}
pub fn run(
    exe: &Path,
    data: &Path,
    cwd: &Path,
    env: &BTreeMap<String, String>,
    req: &Invocation,
) -> Result<(Outcome, Duration, Duration)> {
    let start = Instant::now();
    let name = format!("kitecode.{}", nonce()?);
    let profile = TransientStrictAppContainerProfile::create(strict_profile_plan(
        &name,
        StrictAppContainerNetwork::Off,
    )?)?;
    let mut lease = StrictAppContainerAclLease::resources(
        &profile,
        path(exe.parent().unwrap())?,
        path(data)?,
        path(cwd)?,
        req.writable,
    )?;
    let image = path(exe)?;
    let args = std::iter::once(image)
        .chain(req.args.iter().map(String::as_str))
        .map(quote_argument)
        .collect::<Vec<_>>()
        .join(" ");
    let mut block = Vec::new();
    let mut env = env.clone();
    env.insert(
        "SystemRoot".into(),
        std::env::var("SystemRoot").map_err(|_| "system_missing")?,
    );
    for (name, value) in env {
        block.extend(format!("{name}={value}\0").encode_utf16());
    }
    block.push(0);
    let handles = [stdio()?, stdio()?, stdio()?];
    let raw = job::create_job(if req.children == Children::Deny {
        1
    } else {
        16
    })
    .map_err(|e| e.to_string())?;
    let owner = unsafe { OwnedHandle::from_raw_handle(raw.0) };
    if req.cancel.load(Ordering::Acquire) {
        return Err("cancelled_before_spawn".into());
    }
    let child = restricted_token::spawn_with_job_identity(
        raw,
        image,
        &args,
        path(cwd)?,
        &block,
        HANDLE(handles[0].as_raw_handle()),
        HANDLE(handles[1].as_raw_handle()),
        HANDLE(handles[2].as_raw_handle()),
        Some(&profile),
    )
    .map_err(|e| e.to_string())?;
    let spawn = start.elapsed();
    drop(handles);
    let outcome = loop {
        if req.cancel.load(Ordering::Acquire) {
            break Ok(Outcome::Cancelled);
        }
        if start.elapsed() >= req.timeout {
            break Ok(Outcome::TimedOut);
        }
        match unsafe { WaitForSingleObject(child.process_handle(), 2) } {
            WAIT_OBJECT_0 => {
                break job::child_exit_code(child.process_handle())
                    .map(|c| Outcome::Exit(c as i32))
                    .map_err(|_| "exit_unknown".to_string())
            }
            windows::Win32::Foundation::WAIT_TIMEOUT => continue,
            _ => break Err("wait_failed".into()),
        }
    };
    let cleanup = Instant::now();
    let empty = job::terminate_job_and_confirm(raw, 5000).confirmed();
    let stopped = unsafe { WaitForSingleObject(child.process_handle(), 5000) } == WAIT_OBJECT_0;
    drop(child);
    drop(owner);
    if !empty || !stopped {
        return Err("tree_stop_unknown".into());
    }
    lease.finish()?;
    drop(lease);
    profile.finish()?;
    Ok((outcome?, spawn, cleanup.elapsed()))
}
