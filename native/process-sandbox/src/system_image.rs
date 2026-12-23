//! Short offline console calls. No shell lookup, command string or workspace ACL.
use super::*;
use kite_windows_runner::{baseline, private_dir, sha256_reader};
use std::{
    ffi::OsString,
    os::windows::{
        ffi::OsStringExt,
        fs::{MetadataExt, OpenOptionsExt},
    },
};
use windows::Win32::{
    Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
    },
    System::SystemInformation::GetSystemDirectoryW,
};

fn image(name: &str) -> Result<(PathBuf, File, String)> {
    baseline::require_windows_10_22h2_or_later()?;
    if !component(name) || !name.is_ascii() || !name.to_ascii_lowercase().ends_with(".exe") {
        return Err("invalid_image".into());
    }
    let mut buffer = [0u16; 32768];
    let n = unsafe { GetSystemDirectoryW(Some(&mut buffer)) } as usize;
    if n == 0 || n >= buffer.len() {
        return Err("invalid_system_directory".into());
    }
    let path = PathBuf::from(OsString::from_wide(&buffer[..n])).join(name);
    let mut file = File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(&path)
        .map_err(ioerr)?;
    let meta = file.metadata().map_err(ioerr)?;
    if !meta.is_file()
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
        || meta.len() > 32 * 1024 * 1024
    {
        return Err("invalid_system_image".into());
    }
    // Only native console applications. No GUI launches, scripts or file associations.
    use std::io::{Seek, SeekFrom};
    let mut header = [0; 64];
    file.read_exact(&mut header).map_err(ioerr)?;
    let offset = u32::from_le_bytes(header[60..64].try_into().unwrap());
    file.seek(SeekFrom::Start(offset.into())).map_err(ioerr)?;
    let mut pe = [0; 94];
    file.read_exact(&mut pe).map_err(ioerr)?;
    if &header[..2] != b"MZ" || &pe[..4] != b"PE\0\0" || pe[92..94] != [3, 0] {
        return Err("not_console_image".into());
    }
    file.rewind().map_err(ioerr)?;
    let digest = sha256_reader(&file).map_err(ioerr)?;
    Ok((path, file, digest))
}
pub fn digest(name: &str) -> Result<String> {
    image(name).map(|v| v.2)
}
pub struct Completion {
    pub code: i32,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub output: Option<Vec<u8>>,
    pub stages: Stages,
}
pub fn execute(
    name: &str,
    expected: &str,
    args: &[String],
    inputs: &[(String, Vec<u8>)],
    output: Option<&str>,
    cancel: &AtomicBool,
) -> Result<Completion> {
    if cancel.load(Ordering::Acquire) {
        return Err("cancelled_before_spawn".into());
    }
    let (path, _pinned, digest) = image(name)?;
    if digest != expected
        || args.len() > 32
        || args.iter().any(|a| !component(a) || !a.is_ascii())
        || inputs.len() > 16
        || inputs.iter().map(|v| v.1.len()).sum::<usize>() > 8 * 1024 * 1024
    {
        return Err("invalid_operands".into());
    }
    let admitted = |leaf: &str| component(leaf) && args.iter().any(|a| a == leaf);
    if output.is_some_and(|n| !admitted(n)) || inputs.iter().any(|(n, _)| !admitted(n)) {
        return Err("unbound_operand".into());
    }
    let work = PrivateDir::new()?;
    let result = (|| {
        let mut pins = Vec::new();
        for (leaf, bytes) in inputs {
            let target = work.0.join(leaf);
            let mut file = private_dir::new_file(&target)?;
            for chunk in bytes.chunks(65536) {
                if cancel.load(Ordering::Acquire) {
                    return Err("cancelled_before_spawn".into());
                }
                file.write_all(chunk).map_err(ioerr)?;
            }
            drop(file);
            pins.push(backend::pin(&target, false)?);
        }
        let slot = output
            .map(|name| directory::OutputSlot::create(&work.0, name))
            .transpose()?;
        let target = output.map(|name| work.0.join(name));
        let env = BTreeMap::new();
        let req = Invocation {
            scope: expected,
            args,
            cwd: Path::new("."),
            env: &env,
            writable: false,
            network: Network::Offline,
            children: Children::Deny,
            timeout: Duration::from_secs(10),
            cancel,
        };
        let (tx, rx) = std::sync::mpsc::sync_channel(512);
        let mut stages = Stages::default();
        let (outcome, _, _) = Streams {
            input: &[],
            output: Some(tx),
            output_limit: 1024 * 1024,
        }
        .run(
            |pipes, stop| {
                backend::launch(
                    &path,
                    None,
                    target.as_deref(),
                    &work.0,
                    &env,
                    &req,
                    pipes,
                    stop,
                    &mut stages,
                )
            },
            &mut false,
        )?;
        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        for (kind, bytes) in rx {
            match kind {
                Stream::Stdout => stdout.extend(bytes),
                Stream::Stderr => stderr.extend(bytes),
            }
        }
        let code = match outcome {
            Outcome::Exit(c) => c,
            Outcome::TimedOut => return Err("process_timeout".into()),
            Outcome::Cancelled => return Err("process_cancelled".into()),
        };
        let output = if code == 0 {
            slot.map(|s| s.collect(cancel)).transpose()?
        } else {
            None
        };
        Ok(Completion {
            code,
            stdout,
            stderr,
            output,
            stages,
        })
    })();
    work.close()?;
    result
}
