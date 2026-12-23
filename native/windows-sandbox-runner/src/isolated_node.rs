//! One offline Node or Python invocation. Host requests are data, never a shell command.
//! The guest sees only a disposable view. No profile, project or network ACLs
//! are granted. Only the runner can issue the final cleanup receipt.
use super::{
    build_env_block, create_stdio, decode_frame, job, pin_executable, restricted_token,
    CancelWatcher,
};
use kite_windows_runner::appcontainer_profile::{
    strict_profile_plan, StrictAppContainerAclLease, StrictAppContainerNetwork,
    TransientStrictAppContainerProfile,
};
use std::{
    fs::{self, File},
    io::{Read, Write},
    os::windows::io::FromRawHandle,
    path::{Path, PathBuf},
    time::Instant,
};
use windows::Win32::Foundation::{CloseHandle, HANDLE};

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    node: PathBuf,
    digest: String,
    source: String,
    #[serde(default)]
    service: bool,
    #[serde(default)]
    modules: usize,
    #[serde(default, rename = "nextDev")]
    next_dev: bool,
    #[serde(default)]
    broker: bool,
    #[serde(default)]
    vfs: bool,
    store: Option<super::project_store::Lease>,
    image: Option<super::project_store::Image>,
}

fn path(p: &Path) -> Result<&str, String> {
    p.to_str().ok_or_else(|| "isolated_path_invalid".into())
}
fn collect(mut pipe: File) -> std::thread::JoinHandle<Result<String, String>> {
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let mut chunk = [0u8; 8192];
        let mut exceeded = false;
        loop {
            let count = pipe.read(&mut chunk).map_err(|_| "isolated_pipe_failed")?;
            if count == 0 {
                break;
            }
            if bytes.len() + count > 65536 {
                exceeded = true;
            } else {
                bytes.extend_from_slice(&chunk[..count]);
            }
        }
        if exceeded {
            return Err("isolated_output_limit".into());
        }
        String::from_utf8(bytes).map_err(|_| "isolated_output_invalid".into())
    })
}

fn receive_modules(root: &Path, count: usize, next_dev: bool) -> Result<(), String> {
    if count > 12000 {
        return Err("project_count_limit".into());
    }
    let mut input = std::io::stdin().lock();
    let mut last_parent = None;
    let mut compiler = false;
    let mut remaining = 128 * 1024 * 1024usize;
    for _ in 0..count {
        let mut head = [0u8; 8];
        input.read_exact(&mut head).map_err(|_| "project_header")?;
        let len = u32::from_le_bytes(head[..4].try_into().unwrap()) as usize;
        let size = u32::from_le_bytes(head[4..].try_into().unwrap()) as usize;
        if len == 0 || len > 4096 {
            return Err("project_size_limit".into());
        }

        let mut name = vec![0; len];
        input.read_exact(&mut name).map_err(|_| "project_name")?;
        let name = std::str::from_utf8(&name).map_err(|_| "project_utf8")?;
        const SWC: &str = "node_modules/@next/swc-win32-x64-msvc/next-swc.win32-x64-msvc.node";
        if next_dev && (name == SWC || name.strip_prefix("node_modules/next/") == Some(SWC)) {
            if compiler || size > 192 * 1024 * 1024 {
                return Err("compiler_size_limit".into());
            }
            compiler = true;
        } else {
            if size > 12 * 1024 * 1024 || size > remaining {
                return Err("project_size_limit".into());
            }
            remaining -= size;
        }
        if name.split('/').count() > 33
            || !name.split('/').all(|p| {
                let base = p.split('.').next().unwrap_or("").to_ascii_lowercase();
                !p.is_empty()
                    && !p.starts_with('.')
                    && !p.ends_with(['.', ' '])
                    && !matches!(
                        base.as_str(),
                        "con" | "prn" | "aux" | "nul" | "credentials" | "secret" | "secrets"
                    )
                    && !(base.len() == 4 && (base.starts_with("com") || base.starts_with("lpt")))
                    && p.chars()
                        .all(|c| c.is_alphanumeric() || "_@+.,()[]$ -".contains(c))
            })
        {
            return Err("project_path_denied".into());
        }
        let target = root.join(name);
        // Only the runner can populate this view before the guest starts.
        let parent = target.parent().ok_or("project_parent")?;
        if last_parent.as_deref() != Some(parent) {
            fs::create_dir_all(parent).map_err(|_| "project_directory")?;
            last_parent = Some(parent.to_path_buf());
        }
        let mut file = File::create_new(target).map_err(|_| "project_create")?;
        let written = std::io::copy(&mut input.by_ref().take(size as u64), &mut file)
            .map_err(|_| "project_copy")?;
        if written != size as u64 {
            return Err("project_incomplete".into());
        }
    }
    if next_dev && !compiler {
        return Err("compiler_missing".into());
    }
    Ok(())
}

fn execute(
    req: Request,
    root: &Path,
    name: &str,
    python: bool,
) -> Result<serde_json::Value, String> {
    let workspace = root.join("work");
    let runtime = root.join("temp");
    let bin = root.join("bin");
    for dir in [&workspace, &runtime, &bin] {
        fs::create_dir(dir).map_err(|_| "isolated_directory_failed")?;
    }
    let checkout = Instant::now();
    let image = req
        .image
        .as_ref()
        .map(|spec| spec.checkout(&bin, "node.exe"))
        .transpose()?;
    let reused = req.image.as_ref().is_some_and(|spec| spec.hit);
    let store = req
        .store
        .as_ref()
        .map(|spec| spec.checkout(&workspace, "node_modules", req.modules))
        .transpose()?;
    let checkout_us = checkout.elapsed().as_micros();
    let started = Instant::now();
    let profile = TransientStrictAppContainerProfile::create(strict_profile_plan(
        name,
        StrictAppContainerNetwork::Off,
    )?)?;
    let profile_us = started.elapsed().as_micros();
    let mut lease = StrictAppContainerAclLease::readonly(
        &profile,
        [path(&workspace)?, path(&runtime)?, path(&bin)?],
    )?;
    let acl_us = started.elapsed().as_micros() - profile_us;
    let preparation = Instant::now();
    // The trusted runtime and module tree have disjoint destinations for
    // Node. Join both before granting cache access or launching the guest.
    // Python's runtime files and executable share bin, so keep them serial.
    let prepare_runtime = || -> Result<_, String> {
        let node = bin.join(if python { "python.exe" } else { "node.exe" });
        let start = Instant::now();
        if reused {
            // Both images are independent, immutable pins. Join both
            // verifications before making the child process observable.
            return std::thread::scope(|scope| {
                let original = std::thread::Builder::new()
                    .spawn_scoped(scope, || {
                        let _source = pin_executable(req.node, &req.digest, "node")
                            .map_err(|_| "isolated_runtime_changed")?;
                        Ok::<_, String>(start.elapsed().as_micros())
                    })
                    .map_err(|_| "isolated_runtime_worker_failed")?;
                let pin = pin_executable(node, &req.digest, "node")
                    .map_err(|_| "isolated_copy_changed")?;
                let check = start.elapsed().as_micros();
                let verified = original
                    .join()
                    .map_err(|_| "isolated_runtime_worker_failed")??;
                Ok((pin, verified, 0, check))
            });
        }
        let source = pin_executable(req.node, &req.digest, "node")
            .map_err(|_| "isolated_runtime_changed")?;
        let verify = start.elapsed().as_micros();
        fs::copy(&source.path, &node).map_err(|_| "isolated_copy_failed")?;
        let copied = start.elapsed().as_micros();
        let pin = pin_executable(node, &req.digest, "node").map_err(|_| "isolated_copy_changed")?;
        Ok((
            pin,
            verify,
            copied - verify,
            start.elapsed().as_micros() - copied,
        ))
    };
    let mut modules_us = 0;
    let (executable, verify_us, copy_us, check_us) = if !python && req.modules > 0 {
        std::thread::scope(|scope| -> Result<_, String> {
            let task = std::thread::Builder::new()
                .spawn_scoped(scope, prepare_runtime)
                .map_err(|_| "isolated_runtime_worker_failed")?;
            let incoming = Instant::now();
            let modules = receive_modules(&workspace, req.modules, req.next_dev);
            modules_us = incoming.elapsed().as_micros();
            let runtime = task.join().map_err(|_| "isolated_runtime_worker_failed")?;
            modules?;
            runtime
        })?
    } else {
        receive_modules(
            if python { &bin } else { &workspace },
            req.modules,
            req.next_dev,
        )?;
        prepare_runtime()?
    };
    let prepare_us = preparation.elapsed().as_micros();
    if req.next_dev {
        let cache = workspace.join(".next");
        fs::create_dir(&cache).map_err(|_| "cache_directory_failed")?;
        lease.add_build_cache(path(&cache)?)?;
    }
    let system = std::env::var("SystemRoot").map_err(|_| "isolated_system_missing")?;
    let temp = path(&runtime)?.to_string();
    let env = build_env_block(
        &[
            (
                "SystemDrive".into(),
                std::env::var("SystemDrive").map_err(|_| "isolated_drive_missing")?,
            ),
            ("SystemRoot".into(), system.clone()),
            ("windir".into(), system.clone()),
            ("PATH".into(), format!(r"{system}\System32")),
            ("APPDATA".into(), temp.clone()),
            ("LOCALAPPDATA".into(), temp.clone()),
            ("USERPROFILE".into(), temp.clone()),
            ("TMP".into(), temp.clone()),
            ("TEMP".into(), temp),
        ]
        .into_iter()
        .collect(),
    );
    let event = job::create_cancel_event().map_err(|e| e.to_string())?;
    let service = req.service;
    let (tx, rx) = std::sync::mpsc::sync_channel(2);
    let cancel = CancelWatcher::watch(event, name.into(), service.then_some(tx))?;
    let exe = path(&executable.path)?;
    let cwd = path(&workspace)?;
    let handles = create_stdio()?;
    // Each endpoint has exactly one owner, even on pre-launch failure.
    let file = |handle: HANDLE| unsafe { File::from_raw_handle(handle.0) };
    let (input, writer, output, out, errors, err) = (
        file(handles.0),
        file(handles.1),
        file(handles.2),
        file(handles.3),
        file(handles.4),
        file(handles.5),
    );
    let mut writer = writer;
    let stdout = if service {
        std::thread::spawn(move || {
            let mut stream = output;
            let mut chunk = [0u8; 8192];
            let mut destination = std::io::stdout();
            loop {
                let n = stream.read(&mut chunk).map_err(|_| "service_read_failed")?;
                if n == 0 {
                    break;
                }
                destination
                    .write_all(&chunk[..n])
                    .and_then(|_| destination.flush())
                    .map_err(|_| "service_forward_failed")?;
            }
            Ok(String::new())
        })
    } else {
        collect(output)
    };
    let stderr = collect(errors);
    let owner = job::create_job(if service { 1 } else { 16 }).map_err(|e| e.to_string())?;
    let mode = if service {
        r#"-e "const lines=require('node:readline').createInterface({input:process.stdin});lines.once('line',s=>eval(Buffer.from(s,'base64').toString()))""#
    } else {
        "-"
    };
    let arguments = if python {
        if service {
            format!(
                r#""{exe}" -I -S -B -X utf8 -c "import json,sys;exec(json.loads(sys.stdin.readline()))""#
            )
        } else {
            format!(r#""{exe}" -I -S -B -X utf8 -"#)
        }
    } else {
        // No links can be created by the record decoder. Do not require
        // Node's JS realpath walker to lstat the drive root (outside the SID).
        let resolve = if req.modules > 0 {
            "--preserve-symlinks --preserve-symlinks-main"
        } else {
            ""
        };
        let vfs = if req.vfs { "--experimental-vfs" } else { "" };
        let heap = if req.next_dev { 512 } else { 192 };
        format!(
            r#""{exe}" --max-old-space-size={heap} --input-type=commonjs {resolve} {vfs} {mode}"#
        )
    };
    let spawn = Instant::now();
    let child = restricted_token::spawn_with_job_identity(
        owner,
        exe,
        &arguments,
        cwd,
        &env,
        handles.0,
        handles.3,
        handles.5,
        Some(&profile),
    );
    let spawn_us = spawn.elapsed().as_micros();
    let running = Instant::now();
    drop((input, out, err));
    // Feeding the original pipe avoids Node resolving a filesystem entry
    // through inaccessible ancestors of the AppContainer's private view.
    let feed = std::thread::spawn(move || {
        if !service {
            return writer.write_all(req.source.as_bytes());
        }
        if python {
            writeln!(writer, "{}", serde_json::to_string(&req.source)?)?;
        } else {
            use base64::Engine;
            writeln!(
                writer,
                "{}",
                base64::engine::general_purpose::STANDARD.encode(req.source.as_bytes())
            )?;
        }
        for data in rx {
            writer.write_all(&data)?;
            writer.write_all(b"\n")?;
        }
        Ok(())
    });
    let status = child.as_ref().map_err(|e| e.to_string()).and_then(|p| {
        let (timed_out, cancelled) = job::wait_for_process(
            p.process_handle(),
            event,
            if service && !python {
                None
            } else {
                Some(if python && service { 30000 } else { 15000 })
            },
        )
        .map_err(|e| e.to_string())?;
        if service && cancelled {
            return Ok(0);
        }
        if timed_out || cancelled {
            return Err("isolated_cancelled_or_timeout".into());
        }
        job::child_exit_code(p.process_handle()).map_err(|_| "isolated_exit_unknown".into())
    });
    let guest_us = running.elapsed().as_micros();
    let stop = Instant::now();
    let stopped = job::terminate_job_and_confirm(owner, 5000);
    // A Job count of zero and the process object's signalled state are
    // independent observations. Wait for both before revoking access.
    let exited = child.as_ref().is_err()
        || child.as_ref().is_ok_and(|p| unsafe {
            windows::Win32::System::Threading::WaitForSingleObject(p.process_handle(), 5000)
                == windows::Win32::Foundation::WAIT_OBJECT_0
        });
    drop(child);
    unsafe { CloseHandle(owner) }.map_err(|_| "isolated_job_close_failed")?;
    cancel.stop_and_join()?;
    if !stopped.confirmed() || !exited {
        return Err("isolated_stop_unknown".into());
    }
    let stop_us = stop.elapsed().as_micros();
    let delivered = feed.join();
    let output = stdout.join();
    let diagnostic = stderr.join();
    drop(executable);
    let cleanup = Instant::now();
    lease.finish()?;
    drop(lease);
    let revoke_us = cleanup.elapsed().as_micros();
    profile.finish()?;
    let delete_us = cleanup.elapsed().as_micros() - revoke_us;
    // Cleanup is now confirmed independently of the guest's outcome. Never
    // publish partial output, even when a pipe fails after a zero exit.
    let exit = status.ok();
    let stdout = output.ok().and_then(Result::ok);
    let stderr = diagnostic.ok().and_then(Result::ok);
    let complete = matches!(delivered, Ok(Ok(()))) && stdout.is_some() && stderr.is_some();
    if complete && exit == Some(0) {
        if let Some(store) = store {
            store.put_back()?;
        }
        if let Some(image) = image {
            image.put_back()?;
        }
    }
    Ok(serde_json::json!({
        "exit": if complete { exit } else { None },
        "stdout": if complete && exit == Some(0) { stdout } else { None },
        "stderr": stderr, "stopped":true,
        "timingUs": {
            "checkout":checkout_us, "imageHit":u8::from(reused), "profile":profile_us, "acl":acl_us, "prepare":prepare_us,
            "verify":verify_us, "copy":copy_us, "verifyCopy":check_us,
            "receive":modules_us, "spawn":spawn_us, "guest":guest_us,
            "stop":stop_us,"revoke":revoke_us,"deleteProfile":delete_us
        }
    }))
}

pub(super) fn run(python: bool) -> Result<(), String> {
    let started = Instant::now();
    let bytes =
        decode_frame(&mut std::io::stdin().lock()).map_err(|_| "isolated_request_missing")?;
    let req: Request = serde_json::from_slice(&bytes).map_err(|_| "isolated_request_invalid")?;
    if (req.image.is_some()
        && (req.service || python || req.vfs || req.next_dev || req.modules == 0))
        || (req.store.is_some() && (python || req.vfs || req.next_dev || req.modules == 0))
        || req.source.len() > 4 * 1024 * 1024
        || !req.node.is_absolute()
        || req.node.file_name().and_then(|s| s.to_str())
            != Some(if python { "python.exe" } else { "node.exe" })
        || req.vfs
            && (python
                || req.next_dev
                || req.modules == 0
                || req.digest != "b1ace379282a421fdd144e7b4b6870bec23daba268f8919e3405b307d7c5500e")
        || req.next_dev && (!req.service || req.modules == 0)
        || req.broker && (!python || !req.service)
        || python && (req.next_dev || req.modules == 0 || req.service != req.broker)
    {
        return Err("isolated_request_invalid".into());
    }
    let mut id = [0u8; 16];
    getrandom::getrandom(&mut id).map_err(|_| "isolated_random_failed")?;
    let name = format!("kitecode.{:032x}", u128::from_le_bytes(id));
    let root = std::env::temp_dir().join(&name);
    fs::create_dir(&root).map_err(|_| "isolated_temp_failed")?;
    let serving = req.service;
    let project = req.modules > 0;
    let initial_us = started.elapsed().as_micros();
    let result = execute(req, &root, &name, python);
    let cleanup = Instant::now();
    // Only release the known disposable artifacts. A newly introduced
    // entry must prevent success, never trigger recursive deletion.
    let remove = |path: &Path, directory: bool| -> Result<(), String> {
        for delay in [0, 25, 75, 150, 300, 600] {
            std::thread::sleep(std::time::Duration::from_millis(delay));
            let removed = if directory {
                fs::remove_dir(path)
            } else {
                fs::remove_file(path)
            };
            match removed {
                Ok(()) => return Ok(()),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(err) if matches!(err.raw_os_error(), Some(5 | 32 | 33 | 145)) => continue,
                Err(_) => break,
            }
        }
        Err("isolated_cleanup_failed".into())
    };
    if python && root.join("bin").exists() {
        fs::remove_dir_all(root.join("bin")).map_err(|_| "python_cleanup_failed")?;
    } else {
        remove(&root.join("bin").join("node.exe"), false)?;
    }
    if project && root.join("work").exists() {
        // Only the disposable, read-only view is populated by the broker.
        fs::remove_dir_all(root.join("work")).map_err(|_| "project_cleanup_failed")?;
    }
    for part in ["bin", "work", "temp"] {
        remove(&root.join(part), true)?;
    }
    remove(&root, true)?;
    let mut receipt = result?;
    receipt["timingUs"]["remove"] = serde_json::json!(cleanup.elapsed().as_micros());
    receipt["timingUs"]["initial"] = serde_json::json!(initial_us);
    receipt["timingUs"]["runner"] = serde_json::json!(started.elapsed().as_micros());
    if !serving {
        println!("{}", receipt);
    } else if receipt["exit"] != 0 {
        let code = receipt["stderr"]
            .as_str()
            .and_then(|s| {
                s.lines().find(|line| {
                    line.starts_with("framework_init_")
                        && line.len() < 56
                        && line.bytes().all(|c| c.is_ascii_alphabetic() || c == b'_')
                })
            })
            .unwrap_or("unknown");
        return Err(format!("service_exit_failed:{code}"));
    }
    Ok(())
}
