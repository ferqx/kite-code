//! A disposable, digest-checked Git for Windows runtime. The shared staging
//! cache never receives a Job SID, even when two jobs use the same installation.
use super::*;
use kite_windows_runner::{private_dir, sha256_hex};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use windows::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
};

fn verified(path: &Path, expected: &str, max: u64) -> Result<Vec<u8>> {
    let mut f = File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
        .map_err(ioerr)?;
    let m = f.metadata().map_err(ioerr)?;
    if !m.is_file() || m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 || m.len() > max {
        return Err("bash_runtime_invalid".into());
    }
    let mut bytes = Vec::new();
    f.read_to_end(&mut bytes).map_err(ioerr)?;
    if sha256_hex(&bytes) != expected {
        return Err("bash_runtime_changed".into());
    }
    Ok(bytes)
}

pub(super) fn prepare(
    staged: &Path,
    manifest: &str,
    root: &Path,
    cancel: &AtomicBool,
) -> Result<PathBuf> {
    if !staged.is_absolute() || !staged.ends_with(r"usr\bin\bash.exe") {
        return Err("bash_runtime_invalid".into());
    }
    let bin = staged.parent().unwrap();
    let original = bin.parent().unwrap().parent().unwrap();
    let bytes = verified(&original.join("manifest.json"), manifest, 8 * 1024 * 1024)?;
    let selection: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "bash_manifest_invalid")?;
    let out = root.join(r"usr\bin");
    private_dir::directories(root, &out)?;
    let mut budget = 384 * 1024 * 1024;
    for file in selection["files"]
        .as_array()
        .ok_or("bash_manifest_invalid")?
    {
        if cancel.load(Ordering::Acquire) {
            return Err("cancelled_before_spawn".into());
        }
        let Some(leaf) = file["name"]
            .as_str()
            .and_then(|n| n.strip_prefix("usr/bin/"))
        else {
            continue;
        };
        if !component(leaf)
            || !leaf.is_ascii()
            || !matches!(
                leaf.rsplit('.')
                    .next()
                    .map(str::to_ascii_lowercase)
                    .as_deref(),
                Some("dll" | "exe")
            )
        {
            return Err("bash_runtime_invalid".into());
        }
        let hash = file["sha256"].as_str().ok_or("bash_manifest_invalid")?;
        let bytes = verified(&bin.join(leaf), hash, budget)?;
        budget -= bytes.len() as u64;
        private_dir::new_file(&out.join(leaf))?
            .write_all(&bytes)
            .map_err(ioerr)?;
    }
    for name in ["bash.exe", "msys-2.0.dll", "ktipc.dll"] {
        backend::pin(&out.join(name), false)?;
    }
    Ok(out.join("bash.exe"))
}
