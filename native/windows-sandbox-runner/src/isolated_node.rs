//! One offline Node invocation. Host requests are data, never a shell command.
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
};
use windows::Win32::Foundation::{CloseHandle, HANDLE};

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    node: PathBuf,
    digest: String,
    source: String,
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

fn execute(req: Request, root: &Path, name: &str) -> Result<serde_json::Value, String> {
    let workspace = root.join("work");
    let runtime = root.join("temp");
    let bin = root.join("bin");
    for dir in [&workspace, &runtime, &bin] {
        fs::create_dir(dir).map_err(|_| "isolated_directory_failed")?;
    }
    let profile = TransientStrictAppContainerProfile::create(strict_profile_plan(
        name,
        StrictAppContainerNetwork::Off,
    )?)?;
    let mut lease = StrictAppContainerAclLease::readonly(
        &profile,
        [path(&workspace)?, path(&runtime)?, path(&bin)?],
    )?;
    let node = bin.join("node.exe");
    let source =
        pin_executable(req.node, &req.digest, "node").map_err(|_| "isolated_runtime_changed")?;
    fs::copy(&source.path, &node).map_err(|_| "isolated_copy_failed")?;
    let executable =
        pin_executable(node, &req.digest, "node").map_err(|_| "isolated_copy_changed")?;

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
    let cancel = CancelWatcher::spawn(event, name.into())?;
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
    let stdout = collect(output);
    let stderr = collect(errors);
    let owner = job::create_job(16).map_err(|e| e.to_string())?;
    let child = restricted_token::spawn_with_job_identity(
        owner,
        exe,
        &format!(r#""{exe}" --max-old-space-size=64 --input-type=commonjs -"#),
        cwd,
        &env,
        handles.0,
        handles.3,
        handles.5,
        Some(&profile),
    );
    drop((input, out, err));
    // Feeding the original pipe avoids Node resolving a filesystem entry
    // through inaccessible ancestors of the AppContainer's private view.
    let feed = std::thread::spawn(move || writer.write_all(req.source.as_bytes()));
    let status = child.as_ref().map_err(|e| e.to_string()).and_then(|p| {
        let (timed_out, cancelled) = job::wait_for_process(p.process_handle(), event, Some(15000))
            .map_err(|e| e.to_string())?;
        if timed_out || cancelled {
            return Err("isolated_cancelled_or_timeout".into());
        }
        job::child_exit_code(p.process_handle()).map_err(|_| "isolated_exit_unknown".into())
    });
    let stopped = job::terminate_job_and_confirm(owner, 5000);
    drop(child);
    unsafe { CloseHandle(owner) }.map_err(|_| "isolated_job_close_failed")?;
    cancel.stop_and_join()?;
    if !stopped.confirmed() {
        return Err("isolated_stop_unknown".into());
    }
    let delivered = feed.join();
    let output = stdout.join();
    let diagnostic = stderr.join();
    drop(executable);
    lease.finish()?;
    drop(lease);
    profile.finish()?;
    if matches!(status, Ok(0)) && !matches!(delivered, Ok(Ok(()))) {
        return Err("isolated_input_incomplete".into());
    }
    Ok(
        serde_json::json!({"exit":status?, "stdout":output.map_err(|_|"isolated_stdout_failed")??,
        "stderr":diagnostic.map_err(|_|"isolated_stderr_failed")??,"stopped":true}),
    )
}

pub(super) fn run() -> Result<(), String> {
    let bytes =
        decode_frame(&mut std::io::stdin().lock()).map_err(|_| "isolated_request_missing")?;
    let req: Request = serde_json::from_slice(&bytes).map_err(|_| "isolated_request_invalid")?;
    if req.source.len() > 4 * 1024 * 1024
        || !req.node.is_absolute()
        || req.node.file_name().and_then(|s| s.to_str()) != Some("node.exe")
    {
        return Err("isolated_request_invalid".into());
    }
    let mut id = [0u8; 16];
    getrandom::getrandom(&mut id).map_err(|_| "isolated_random_failed")?;
    let name = format!("kitecode.{:032x}", u128::from_le_bytes(id));
    let root = std::env::temp_dir().join(&name);
    fs::create_dir(&root).map_err(|_| "isolated_temp_failed")?;
    let result = execute(req, &root, &name);
    fs::remove_dir_all(&root).map_err(|_| "isolated_cleanup_failed")?;
    println!("{}", result?);
    Ok(())
}
