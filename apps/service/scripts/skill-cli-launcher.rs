use std::{env, path::PathBuf, process::Command};

// Internal operation used by the bundled publisher. Pin all ancestors and the
// source without FILE_SHARE_DELETE, then rename the verified handle, not a path.
fn move_owned() -> Result<i32, Box<dyn std::error::Error>> {
    use std::ffi::c_void;
    use std::fs::{File, OpenOptions};
    use std::os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle};
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(file: *mut c_void, data: *mut u32) -> i32;
        fn SetFileInformationByHandle(
            file: *mut c_void,
            class: u32,
            data: *const u8,
            len: u32,
        ) -> i32;
    }
    let args: Vec<_> = env::args_os().skip(2).collect();
    if args.len() != 4 || std::mem::size_of::<usize>() != 8 {
        return Err("invalid_move".into());
    }
    let src = PathBuf::from(&args[0]);
    let dest = PathBuf::from(&args[1]);
    let dev = args[2].to_str().ok_or("invalid_device")?.parse::<u64>()?;
    let ino = args[3].to_str().ok_or("invalid_identity")?.parse::<u64>()?;
    let open = |path: &std::path::Path, moving: bool| -> std::io::Result<(File, [u32; 13])> {
        let file = OpenOptions::new()
            .access_mode(if moving { 0x10080 } else { 0x80 })
            .share_mode(3)
            .custom_flags(0x02200000)
            .open(path)?;
        let mut info = [0u32; 13];
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        if info[0] & 0x410 != 0x10 {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        Ok((file, info))
    };
    let mut held = Vec::new();
    for path in [&src, &dest] {
        if !path.is_absolute()
            || path
                .components()
                .any(|part| part == std::path::Component::ParentDir)
        {
            return Err("invalid_path".into());
        }
        for parent in path
            .ancestors()
            .skip(1)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
        {
            held.push(open(parent, false)?.0);
        }
    }
    let (file, info) = open(&src, true)?;
    if u64::from(info[7]) != dev || (u64::from(info[11]) << 32 | u64::from(info[12])) != ino {
        return Err("directory_changed".into());
    }
    let name: Vec<u16> = dest.as_os_str().encode_wide().collect();
    // FILE_RENAME_INFO x64: no replacement, absolute path, length in bytes.
    let mut buffer = vec![0u64; (20 + name.len() * 2 + 2).div_ceil(8)];
    let bytes = unsafe {
        std::slice::from_raw_parts_mut(buffer.as_mut_ptr().cast::<u8>(), buffer.len() * 8)
    };
    bytes[16..20].copy_from_slice(&((name.len() * 2) as u32).to_le_bytes());
    for (word, code) in bytes[20..].chunks_exact_mut(2).zip(name) {
        word.copy_from_slice(&code.to_le_bytes());
    }
    if unsafe {
        SetFileInformationByHandle(file.as_raw_handle(), 3, bytes.as_ptr(), bytes.len() as u32)
    } == 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(0)
}

fn run() -> Result<i32, Box<dyn std::error::Error>> {
    if env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--move-owned-directory")) {
        return move_owned();
    }
    let launcher = env::current_exe()?;
    let script = launcher
        .parent()
        .ok_or("skill_launcher_invalid")?
        .join("main.mjs");
    let runtime = PathBuf::from(env::var_os("KITE_SKILL_NODE").ok_or("skill_runtime_unavailable")?);
    if !runtime.is_absolute() {
        return Err("skill_runtime_unavailable".into());
    }
    let mut cmd = Command::new(&runtime);
    match runtime
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("electron.exe" | "kite.exe" | "node.exe") => {
            cmd.env("ELECTRON_RUN_AS_NODE", "1")
                .arg("--no-global-search-paths");
        }
        Some("bun.exe") => {
            cmd.arg("--no-install").arg("--no-env-file");
        }
        _ => return Err("skill_runtime_unavailable".into()),
    }
    for key in [
        "NODE_PATH",
        "NODE_OPTIONS",
        "NODE_COMPILE_CACHE",
        "BUN_OPTIONS",
    ] {
        cmd.env_remove(key);
    }
    let status = cmd.arg(script).args(env::args_os().skip(1)).status()?;
    Ok(status.code().unwrap_or(1))
}

fn main() {
    std::process::exit(run().unwrap_or_else(|error| {
        eprintln!("{error}");
        1
    }));
}
