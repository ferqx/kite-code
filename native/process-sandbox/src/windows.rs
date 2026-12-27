use super::*;
use kite_windows_runner::{
    appcontainer_profile::{
        strict_profile_plan, StrictAppContainerAclLease, StrictAppContainerNetwork,
        TransientStrictAppContainerProfile,
    },
    job,
    process::{Identity, Launch},
    quote_argument,
    resource_handle::checked_file,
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
    launch(
        exe,
        Access::Snapshot(data),
        cwd,
        env,
        req,
        pipes,
        stop,
        stats,
    )
}

// Never add an AppContainer SID to the installed application or its parent.
// The disposable Runner copy is separate from any writable operands.
struct WorkerCopy<'a> {
    path: PathBuf,
    lease: StrictAppContainerAclLease<'a>,
    file: File,
    directory: File,
    root: PrivateDir,
}
impl<'a> WorkerCopy<'a> {
    fn new(
        profile: &'a TransientStrictAppContainerProfile,
        image: &system_image::PinnedImage,
    ) -> Result<Self> {
        let root = PrivateDir::new()?;
        let directory = pin(&root.0, true)?;
        let lease = StrictAppContainerAclLease::readonly(profile, [path(&root.0)?])?;
        let (path, file) = image.copy_to(&root.0)?;
        Ok(Self {
            path,
            lease,
            file,
            directory,
            root,
        })
    }

    fn finish(mut self) -> Result<()> {
        self.lease.finish()?;
        drop(self.file);
        drop(self.directory);
        self.root.close()
    }
}

pub(super) enum Access<'a, 'stop> {
    #[cfg(feature = "native-test")]
    Snapshot(&'a Path),
    Private(Option<&'a Path>, Option<&'a system_image::PinnedImage>),
    Original {
        files: &'a [(File, bool)],
        control: &'a Path,
        root: bool,
        children: bool,
        tunnel: Option<(&'a str, &'a system_image::PinnedImage)>,
        view: Option<&'a projection::View<'stop>>,
    },
}
pub(super) fn launch(
    exe: &Path,
    access: Access<'_, '_>,
    cwd: &Path,
    env: &BTreeMap<String, String>,
    req: &Invocation,
    pipes: streams::Pipes,
    stop: &AtomicBool,
    stats: &mut Stages,
) -> Result<(Outcome, Duration, Duration)> {
    let start = Instant::now();
    use kite_windows_runner::network_guard;
    let guard = if network_guard::choice() == network_guard::ENABLED {
        Some(network_guard::acquire().ok_or("windows_sandbox_required")?)
    } else if cfg!(feature = "native-test") {
        None
    } else {
        return Err("windows_sandbox_required".into());
    };
    stats.network_guard = guard.is_some();
    let name = match &guard {
        Some(lease) => lease.invocation.clone(),
        None => format!("kitecode.{}", nonce()?),
    };
    let mut profile = TransientStrictAppContainerProfile::create(strict_profile_plan(
        &name,
        StrictAppContainerNetwork::Off,
    )?)?;
    stats.profile = start.elapsed();
    let grant = Instant::now();
    if matches!(access, Access::Private(Some(_), _)) {
        profile.require_user_owned_output();
    }
    let mut volume_lease = None;
    let volume = if let Access::Private(Some(base), _) = access {
        let original = pin(base, true)?;
        let alias = kite_windows_runner::private_volume::PrivateVolume::bind(&original, &profile)?;
        if identity(&original)? != identity(&pin(Path::new(&alias.root), true)?)? {
            return Err("volume_identity_changed".into());
        }
        let relative = cwd.strip_prefix(base).map_err(|_| "private_path_invalid")?;
        let target = Path::new(&alias.root).join(relative);
        if identity(&pin(cwd, true)?)? != identity(&pin(&target, true)?)? {
            return Err("private_path_changed".into());
        }
        volume_lease = Some(StrictAppContainerAclLease::private_operands(
            &profile,
            path(base)?,
            false,
        )?);
        Some((alias, target))
    } else {
        None
    };
    let mut lease = None;
    let mut mount = None;
    let mut working = cwd;
    let mut direct = None;
    let mut worker = None;
    let mut proxy = None;
    match access {
        #[cfg(feature = "native-test")]
        Access::Snapshot(data) => {
            lease = Some(StrictAppContainerAclLease::resources(
                &profile,
                path(exe.parent().unwrap())?,
                path(data)?,
                path(cwd)?,
                req.writable,
            )?)
        }
        Access::Private(output, runner) => {
            worker = runner
                .map(|image| WorkerCopy::new(&profile, image))
                .transpose()?;
            lease = Some(StrictAppContainerAclLease::private_operands(
                &profile,
                path(cwd)?,
                output.is_some(),
            )?)
        }
        Access::Original {
            files,
            control,
            root,
            children,
            tunnel,
            view,
        } => {
            if tunnel.is_some() && (!root || !children || guard.is_none()) {
                return Err("proxy_scope_denied".into());
            }
            if let Some((url, image)) = tunnel {
                worker = Some(WorkerCopy::new(&profile, image)?);
                proxy = Some(url);
            }
            direct = Some(kite_windows_runner::read_lease::ReadLease::create(
                &profile,
                files,
                &name,
                control,
                path(cwd)?,
                root,
                req.cancel,
            )?);
            if let Some(view) = view {
                working = view.path();
                lease = Some(StrictAppContainerAclLease::private_operands(
                    &profile,
                    path(working)?,
                    false,
                )?);
                mount = Some(view.start()?);
            }
        }
    }
    stats.grant = grant.elapsed();
    let cwd = volume.as_ref().map(|v| v.1.as_path()).unwrap_or(working);
    let image = match (&worker, proxy) {
        (Some(copy), None) => path(&copy.path)?,
        _ => path(exe)?,
    };
    let args = std::iter::once(image)
        .chain(req.args.iter().map(String::as_str))
        .map(quote_argument)
        .collect::<Vec<_>>()
        .join(" ");
    let mut env = env.clone();
    env.extend(kite_windows_runner::appcontainer_profile::offline_environment(path(cwd)?)?);
    if matches!(access, Access::Private(_, _)) && req.children == Children::Inherit {
        let bin = path(exe.parent().ok_or("invalid_interpreter")?)?;
        let search = env.get("PATH").ok_or("missing_system_path")?;
        env.insert("PATH".into(), format!("{bin};{search}"));
        env.insert("HOME".into(), path(cwd)?.to_owned());
        env.insert("PSModulePath".into(), format!(r"{bin}\Modules"));
        env.insert("POWERSHELL_UPDATECHECK".into(), "Off".into());
        env.insert("PSModuleAnalysisCachePath".into(), "NUL".into());
        env.insert("POWERSHELL_TELEMETRY_OPTOUT".into(), "1".into());
    }
    let handles = [
        HANDLE(pipes.stdin.as_raw_handle()),
        HANDLE(pipes.stdout.as_raw_handle()),
        HANDLE(pipes.stderr.as_raw_handle()),
    ];
    for handle in handles {
        unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT.0, HANDLE_FLAG_INHERIT) }
            .map_err(|_| "stdio_inherit")?;
    }
    let raw = job::create_job(if req.children == Children::Deny {
        1
    } else {
        16
    })
    .map_err(|e| e.to_string())?;
    let owner = unsafe { OwnedHandle::from_raw_handle(raw.0) };
    if req.cancel.load(Ordering::Acquire) || stop.load(Ordering::Acquire) {
        return Err("cancelled_before_spawn".into());
    }
    // Never replace a lost channel with an unrelated lease for a running Job.
    let revoked = || {
        guard
            .as_ref()
            .is_some_and(|lease| network_guard::choice() != network_guard::ENABLED || !lease.live())
    };
    if revoked() {
        return Err("windows_sandbox_required".into());
    }
    let mut channel = None;
    let creating = Instant::now();
    let started = (|| {
        if let (Some(url), Some(copy)) = (proxy, &worker) {
            let relay = crate::tunnel::open(raw, &profile, &env, url, &copy.path, req.cancel)?;
            env.insert("HTTPS_PROXY".into(), relay.url.clone());
            channel = Some(relay);
        }
        if req.cancel.load(Ordering::Acquire) || stop.load(Ordering::Acquire) || revoked() {
            return Err("cancelled_before_spawn".into());
        }
        let block = environment(&env);

        Launch {
            image,
            command_line: &args,
            cwd: path(cwd)?,
            environment: &block,
            streams: handles,
        }
        .start(raw, Identity::Container(&profile))
    })();
    let child = match started {
        Ok(child) => child,
        Err(error) => {
            if proxy.is_some() {
                if !job::terminate_job_and_confirm(raw, 5000).confirmed() {
                    return Err("tree_stop_unknown".into());
                }
                if let Some(relay) = channel {
                    relay.close()?;
                }
            }
            return Err(error);
        }
    };
    stats.create = creating.elapsed();
    let spawn = start.elapsed();
    let running = Instant::now();
    drop(pipes);
    let mut checked = running;
    let outcome = loop {
        if checked.elapsed() >= Duration::from_millis(100) {
            if revoked() {
                break Err("network_lease_lost".into());
            }
            checked = Instant::now();
        }
        if req.cancel.load(Ordering::Acquire) || stop.load(Ordering::Acquire) {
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
    stats.run = running.elapsed();
    let cleanup = Instant::now();
    let empty = job::terminate_job_and_confirm(raw, 5000).confirmed();
    let stopped = unsafe { WaitForSingleObject(child.process_handle(), 5000) } == WAIT_OBJECT_0;
    drop(child);
    drop(owner);
    if !empty || !stopped {
        return Err("tree_stop_unknown".into());
    }
    if let Some(channel) = channel {
        channel.close()?;
    }
    stats.stop = cleanup.elapsed();
    let revoke = Instant::now();
    if let Some(mount) = &mount {
        mount.retire()?;
    }
    if let Some(mut l) = lease.take() {
        l.finish()?;
    }
    if let Some(mut l) = direct.take() {
        l.finish()?;
    }
    drop(mount);
    drop(lease);
    drop(direct);
    if let Some(mut l) = volume_lease.take() {
        l.finish()?;
    }
    drop(volume_lease);
    drop(volume);
    if let Some(copy) = worker.take() {
        copy.finish()?;
    }
    drop(worker);
    stats.revoke = revoke.elapsed();
    let remove = Instant::now();
    profile.finish()?;
    stats.remove_profile = remove.elapsed();
    let outcome = outcome?;
    if matches!(outcome, Outcome::Exit(_)) && revoked() {
        return Err("network_lease_lost".into());
    }
    Ok((outcome, spawn, cleanup.elapsed()))
}

pub fn identity(file: &File) -> Result<(u64, u64)> {
    use windows::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|_| "resource_identity_unknown")?;
    Ok((
        info.dwVolumeSerialNumber.into(),
        (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
    ))
}

pub(super) fn environment(env: &BTreeMap<String, String>) -> Vec<u16> {
    let mut block = Vec::new();
    for (name, value) in env {
        block.extend(format!("{name}={value}\0").encode_utf16());
    }
    block.push(0);
    block
}
