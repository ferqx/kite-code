//! Short offline console calls. Fixed image and argv, with a read lease only for original-directory launches.
use super::*;
use kite_windows_runner::{baseline, private_dir, resource_handle::lease_file, sha256_reader};
const MAX_LEASE_OBJECTS: usize = 12_000;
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
    check_pe(&mut file, false)?;
    let digest = sha256_reader(&file).map_err(ioerr)?;
    Ok((path, file, digest))
}
fn check_pe(file: &mut File, library: bool) -> Result<()> {
    // Only native console applications. No GUI launches, scripts or file associations.
    use std::io::{Seek, SeekFrom};
    let mut header = [0; 64];
    file.read_exact(&mut header).map_err(ioerr)?;
    let offset = u32::from_le_bytes(header[60..64].try_into().unwrap());
    file.seek(SeekFrom::Start(offset.into())).map_err(ioerr)?;
    let mut pe = [0; 94];
    file.read_exact(&mut pe).map_err(ioerr)?;
    if &header[..2] != b"MZ"
        || &pe[..4] != b"PE\0\0"
        || (pe[23] & 0x20 != 0) != library
        || (!library && pe[92..94] != [3, 0])
    {
        return Err("not_console_image".into());
    }
    file.rewind().map_err(ioerr)?;
    Ok(())
}
pub fn digest(name: &str) -> Result<String> {
    image(name).map(|v| v.2)
}

pub(super) struct PinnedImage {
    source: File,
    digest: String,
}

impl PinnedImage {
    fn interpreter(path: &Path) -> Result<Self> {
        let mut source = File::options()
            .read(true)
            .share_mode(FILE_SHARE_READ.0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(path)
            .map_err(ioerr)?;
        let meta = source.metadata().map_err(ioerr)?;
        if !meta.is_file()
            || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
            || meta.len() > 64 * 1024 * 1024
        {
            return Err("invalid_interpreter".into());
        }
        check_pe(&mut source, false)?;
        let digest = sha256_reader(&source).map_err(ioerr)?;
        Ok(Self { source, digest })
    }

    // The installed network service can belong to a different build. Only
    // copy the Runner bound to this command, using the same verified handle.
    fn runner(name: &str, expected: &str) -> Result<Self> {
        let path = Path::new(name);
        let changed = "worker_image_changed";
        if !path.is_absolute() || path.file_name() != Some("kite-windows-runner.exe".as_ref()) {
            return Err(changed.into());
        }
        let image = Self::interpreter(path).map_err(|_| changed)?;
        if image.digest != expected {
            return Err(changed.into());
        }
        Ok(image)
    }

    pub(super) fn copy_to(&self, root: &Path) -> Result<(PathBuf, File)> {
        use std::io::Seek;
        let path = root.join("kite-windows-runner.exe");
        let mut source = &self.source;
        source.rewind().map_err(ioerr)?;
        let mut output = private_dir::new_file(&path)?;
        io::copy(&mut source, &mut output).map_err(ioerr)?;
        drop(output);
        let pin = backend::pin(&path, false)?;
        if sha256_reader(&pin).map_err(ioerr)? != self.digest {
            return Err("worker_copy_changed".into());
        }
        Ok((path, pin))
    }
}

pub struct Completion {
    pub code: i32,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub output: Option<Vec<u8>>,
    pub projected: bool,
    pub mapped_files: usize,
    pub mapped_bytes: usize,
    pub inspected_entries: usize,
    pub directory_entries: usize,
    pub leased_objects: usize,
    pub resource_handles: usize,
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
    execute_private(name, expected, args, inputs, output, false, cancel)
}

/// The trusted host supplies an absolute interpreter asset and its original digest.
/// Only the disposable operand tree is writable. Never grant ACLs on the interpreter.
pub fn execute_private(
    name: &str,
    expected: &str,
    args: &[String],
    inputs: &[(String, Vec<u8>)],
    output: Option<&str>,
    interpreter: bool,
    cancel: &AtomicBool,
) -> Result<Completion> {
    if cancel.load(Ordering::Acquire) {
        return Err("cancelled_before_spawn".into());
    }
    let expression = interpreter && args.first().is_some_and(|arg| arg == "--file-expression");
    let (path, pinned) = if interpreter {
        baseline::require_windows_10_22h2_or_later()?;
        let path = PathBuf::from(name);
        if !path.is_absolute()
            || (!expression
                && !matches!(
                    path.file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_ascii_lowercase()
                        .as_str(),
                    "powershell.exe" | "pwsh.exe"
                ))
            || args.iter().any(|a| a.contains('\0'))
            || args.iter().map(String::len).sum::<usize>() > 7600
        {
            return Err("invalid_interpreter".into());
        }
        let image = if expression {
            if args.len() != 2 {
                return Err("invalid_expression".into());
            }
            PinnedImage::runner(name, expected)?
        } else {
            PinnedImage::interpreter(&path)?
        };
        (path, image)
    } else {
        let (path, source, digest) = image(name)?;
        (path, PinnedImage { source, digest })
    };
    if pinned.digest != expected
        || args.len() > 32
        || (!interpreter && args.iter().any(|a| !component(a) || !a.is_ascii()))
        || inputs.len() > 16
        || inputs.iter().map(|v| v.1.len()).sum::<usize>() > 8 * 1024 * 1024
    {
        return Err("invalid_operands".into());
    }
    let admitted = |leaf: &str| component(leaf) && (interpreter || args.iter().any(|a| a == leaf));
    if output.is_some_and(|n| !admitted(n)) || inputs.iter().any(|(n, _)| !admitted(n)) {
        return Err("unbound_operand".into());
    }
    let work = PrivateDir::new()?;
    let cwd = work.0.join("work");
    private_dir::create(&cwd)?;
    let result = (|| {
        let mut pins = Vec::new();
        for (leaf, bytes) in inputs {
            let target = cwd.join(leaf);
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
        let mut result = capture(
            &path,
            &cwd,
            backend::Access::Private(
                output.map(|_| work.0.as_path()),
                expression.then_some(&pinned),
            ),
            expected,
            args,
            cancel,
            output,
            interpreter && !expression,
        )?;
        result.inspected_entries = inputs.len();
        if result.code == 0 && output.is_some() {
            for item in fs::read_dir(&cwd).map_err(ioerr)? {
                let name = item
                    .map_err(ioerr)?
                    .file_name()
                    .into_string()
                    .map_err(|_| "unadmitted_result")?;
                if !inputs.iter().any(|(leaf, _)| leaf == &name) && Some(name.as_str()) != output {
                    return Err("unadmitted_result".into());
                }
            }
        }
        Ok(result)
    })();
    work.close()?;
    result
}

fn capture(
    path: &Path,
    cwd: &Path,
    access: backend::Access,
    expected: &str,
    args: &[String],
    cancel: &AtomicBool,
    leaf: Option<&str>,
    interpreter: bool,
) -> Result<Completion> {
    let env = BTreeMap::new();
    let req = Invocation {
        scope: expected,
        args,
        cwd: Path::new("."),
        env: &env,
        writable: false,
        network: Network::Offline,
        children: if interpreter
            || matches!(&access, backend::Access::Original { children: true, .. })
        {
            Children::Inherit
        } else {
            Children::Deny
        },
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
        |pipes, stop| backend::launch(path, access, cwd, &env, &req, pipes, stop, &mut stages),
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
        if let Some(name) = leaf {
            let path = cwd.join(name);
            if path.try_exists().map_err(ioerr)? {
                Some(collect(&path, cancel)?)
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    };
    Ok(Completion {
        code,
        stdout,
        stderr,
        output,
        stages,
        projected: false,
        mapped_files: 0,
        mapped_bytes: 0,
        inspected_entries: 0,
        directory_entries: 0,
        leased_objects: 0,
        resource_handles: 0,
    })
}

fn relative_operand(value: &str) -> bool {
    value.split('/').count() <= 16 && value.split('/').all(component)
}

// Only named directories are readable. Intermediate directories are pinned
// against replacement without granting access to any siblings.
// No recursive inheritance, guest-controlled enumeration or output publication.
pub fn execute_original(
    control: &Path,
    root: &str,
    cwd: &str,
    name: &str,
    expected: &str,
    args: &[String],
    entries: &[(String, String)],
    system_image: bool,
    prefer_projection: bool,
    modules: &[(String, String)],
    proxy: Option<(&str, &str, &str)>,
    cancel: &AtomicBool,
) -> Result<Completion> {
    baseline::require_windows_10_22h2_or_later()?;
    let dir = Path::new(cwd);
    let at_root = dir == Path::new(root);
    if !dir.is_absolute()
        || (dir != Path::new(root) && dir.parent() != Some(Path::new(root)))
        || !relative_operand(name)
        || !name.to_ascii_lowercase().ends_with(".exe")
        || (system_image && (dir != Path::new(root) || !component(name) || entries.len() < 2))
        || (!modules.is_empty() && (system_image || dir != Path::new(root)))
        || modules.len() > 16
        || (proxy.is_some()
            && (system_image || !at_root || !modules.is_empty() || entries.len() != 2))
        || entries.len() > 145
        || args.len() > 32
        || args
            .iter()
            .any(|a| !relative_operand(a.strip_suffix('/').unwrap_or(a)))
    {
        return Err("directory_scope_denied".into());
    }
    let worker = proxy
        .map(|(_, path, digest)| PinnedImage::runner(path, digest))
        .transpose()?;
    kite_windows_runner::direct_workspace::with_read_lease(
        root,
        &|| cancel.load(Ordering::Acquire),
        || {
            let _root = backend::pin(Path::new(root), true)?;
            // Explicit module paths may depend on the original working directory.
            // Keep those calls and exact-path consumers on the fixed lease.
            let project = prefer_projection
                && at_root
                && !system_image
                && proxy.is_none()
                && modules.is_empty()
                && entries.iter().any(|(leaf, _)| leaf.ends_with('/'))
                && projection::available();
            let mut selection = Vec::new();
            let mut sources = Vec::new();
            let mut files = Vec::new();
            let system = if system_image {
                let pinned = image(name)?;
                if pinned.2 != expected {
                    return Err("image_changed".into());
                }
                Some(pinned)
            } else {
                None
            };
            let mut found = system_image;
            let mut libraries = 0;
            let mut admitted = false;
            let mut inspected = 0;
            let mut parents = BTreeMap::new();
            let exe = system
                .as_ref()
                .map(|p| p.0.clone())
                .unwrap_or_else(|| dir.join(name.replace('/', "\\")));
            for (leaf, identity) in entries {
                if cancel.load(Ordering::Acquire) {
                    return Err("cancelled_before_spawn".into());
                }
                if files.len() >= MAX_LEASE_OBJECTS {
                    return Err("directory_limit".into());
                }

                let is_dir = leaf.is_empty() || leaf.ends_with('/');
                let relative = leaf.strip_suffix('/').unwrap_or(leaf);
                if leaf.is_empty() {
                    if !files.is_empty() {
                        return Err("invalid_root".into());
                    }
                } else {
                    if system_image && (leaf == name || (is_dir && !args.contains(leaf))) {
                        return Err("invalid_system_operand".into());
                    }
                    let named = |p: &str| args.iter().any(|arg| arg == p || arg == leaf);
                    let folder = relative.rsplit_once('/').map(|(p, _)| p);
                    if !admitted
                        || (!at_root && (is_dir || folder.is_some() || leaf != name))
                        || (at_root && leaf != name && !named(relative))
                        || !relative_operand(relative)
                    {
                        return Err("invalid_entry".into());
                    }
                    if let Some(parent) = folder {
                        let mut path = dir.to_owned();
                        for segment in parent.split('/') {
                            path.push(segment);
                            if !parents.contains_key(&path) {
                                parents.insert(path.clone(), backend::pin(&path, true)?);
                            }
                        }
                    }
                }
                let path = if leaf.is_empty() {
                    dir.to_owned()
                } else {
                    dir.join(relative.replace('/', "\\"))
                };
                if project && !leaf.is_empty() && leaf != name {
                    if !relative.split('/').all(directory_member) {
                        return Err("directory_scope_denied".into());
                    }
                    let handle = backend::pin(&path, is_dir)?;
                    verify_identity(&handle, identity)?;
                    sources.push(handle);
                    selection.push(
                        path.strip_prefix(dir)
                            .map_err(|_| "invalid_entry")?
                            .to_owned(),
                    );
                    continue;
                }
                let mut handle = lease_file(&path, is_dir, 384 * 1024 * 1024)?;
                verify_identity(&handle, identity)?;
                let program = leaf == name;
                let library = modules.iter().find(|m| m.0 == *leaf);
                let mut digest = expected;
                if let Some((_, hash)) = library {
                    if program
                        || is_dir
                        || !leaf.to_ascii_lowercase().ends_with(".dll")
                        || !args.contains(leaf)
                    {
                        return Err("invalid_library".into());
                    }
                    libraries += 1;
                    digest = hash;
                }
                if program || library.is_some() {
                    check_pe(&mut handle, library.is_some())?;
                    if handle.metadata().map_err(ioerr)?.len() > 32 * 1024 * 1024
                        || sha256_reader(&handle).map_err(ioerr)? != digest
                    {
                        return Err("image_changed".into());
                    }
                    found |= program;
                }
                admitted |= is_dir;
                files.push((handle, program || library.is_some() || is_dir));
                if !is_dir {
                    inspected += 1;
                } else if !leaf.is_empty() {
                    pin_directory(&path, 0, None, &mut files, &mut inspected, cancel)?;
                }
            }
            if !found || !admitted || libraries != modules.len() {
                return Err("scope_denied".into());
            }
            if !at_root {
                pin_directory(dir, 0, Some(name), &mut files, &mut inspected, cancel)?;
            }
            let view = project
                .then(|| projection::View::new(dir, selection, cancel))
                .transpose()?;
            let outcome = capture(
                &exe,
                dir,
                backend::Access::Original {
                    files: &files,
                    control,
                    root: at_root,
                    children: !system_image && at_root,
                    tunnel: proxy
                        .zip(worker.as_ref())
                        .map(|((url, _, _), image)| (url, image)),
                    view: view.as_ref(),
                },
                expected,
                args,
                cancel,
                None,
                false,
            );
            // Cleanup is part of the result, even on cancellation or failed launch.
            let summary = view.map(projection::View::close).transpose()?;
            let mut result = outcome?;
            if let Some((seen, files_read, bytes)) = summary {
                result.projected = true;
                result.inspected_entries = inspected + seen;
                result.directory_entries = seen;
                result.mapped_files = files_read;
                result.mapped_bytes = bytes;
            } else {
                result.inspected_entries = inspected;
                result.directory_entries = files.len() - entries.len() + usize::from(!at_root);
            }
            result.leased_objects = files.len();
            result.resource_handles =
                1 + files.len() + parents.len() + sources.len() + usize::from(system.is_some());
            Ok(result)
        },
    )
}
pub(super) fn directory_member(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    component(name)
        && !matches!(
            lower.split('.').next().unwrap(),
            "credentials"
                | "credential"
                | "secrets"
                | "secret"
                | "id_rsa"
                | "id_dsa"
                | "id_ecdsa"
                | "id_ed25519"
        )
        && !matches!(
            lower.rsplit('.').next().unwrap(),
            "pem" | "key" | "p12" | "pfx" | "kdbx"
        )
}
// Inspect metadata only inside an explicitly selected directory. Keep handles
// open to prevent a renamed parent, reparse target or writable alias being used.
fn pin_directory(
    path: &Path,
    depth: usize,
    flat_program: Option<&str>,
    files: &mut Vec<(File, bool)>,
    inspected: &mut usize,
    cancel: &AtomicBool,
) -> Result<()> {
    if depth >= 16 {
        return Err("directory_limit".into());
    }
    let mut count = 0;
    let mut found_program = flat_program.is_none();
    for item in fs::read_dir(path).map_err(ioerr)? {
        if cancel.load(Ordering::Acquire) {
            return Err("cancelled_before_spawn".into());
        }
        if files.len() >= MAX_LEASE_OBJECTS {
            return Err("directory_limit".into());
        }
        let item = item.map_err(ioerr)?;
        let name = item
            .file_name()
            .into_string()
            .map_err(|_| "invalid_entry")?;
        if !directory_member(&name) {
            return Err("directory_scope_denied".into());
        }
        if flat_program.is_some() && count >= 128 {
            return Err("directory_limit".into());
        }
        count += 1;
        if flat_program == Some(name.as_str()) {
            found_program = true;
            continue;
        }
        // Enumeration is a type hint only. lease_file verifies the opened object.
        let is_dir = item.file_type().map_err(ioerr)?.is_dir();
        let child = path.join(name);
        if is_dir && flat_program.is_some() {
            return Err("directory_scope_denied".into());
        }
        let handle = lease_file(&child, is_dir, 384 * 1024 * 1024)?;
        files.push((handle, is_dir));
        if is_dir {
            pin_directory(&child, depth + 1, None, files, inspected, cancel)?;
        } else {
            *inspected += 1;
        }
    }
    if !found_program {
        return Err("entry_changed".into());
    }
    Ok(())
}
fn verify_identity(file: &File, expected: &str) -> Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{FileIdInfo, GetFileInformationByHandleEx, FILE_ID_INFO},
    };
    let mut id = FILE_ID_INFO::default();
    unsafe {
        GetFileInformationByHandleEx(
            HANDLE(file.as_raw_handle()),
            FileIdInfo,
            std::ptr::addr_of_mut!(id).cast(),
            std::mem::size_of_val(&id) as u32,
        )
    }
    .map_err(|_| "entry_unknown")?;
    if format!(
        "{}:{}",
        id.VolumeSerialNumber,
        u128::from_le_bytes(id.FileId.Identifier)
    ) != expected
    {
        return Err("entry_changed".into());
    }
    Ok(())
}

fn collect(path: &Path, cancel: &AtomicBool) -> Result<Vec<u8>> {
    let mut file = backend::pin(path, false)?;
    let length = file.metadata().map_err(ioerr)?.len();
    if length > 8 * 1024 * 1024 {
        return Err("result_too_large".into());
    }
    let mut bytes = Vec::with_capacity(length as usize);
    let mut buffer = [0u8; 65536];
    loop {
        if cancel.load(Ordering::Acquire) {
            return Err("publication_cancelled".into());
        }
        let n = file.read(&mut buffer).map_err(ioerr)?;
        if n == 0 {
            break;
        }
        if bytes.len() + n > length as usize {
            return Err("result_changed".into());
        }
        bytes.extend_from_slice(&buffer[..n]);
    }
    if bytes.len() != length as usize
        || backend::identity(&file)? != backend::identity(&backend::pin(path, false)?)?
    {
        return Err("result_changed".into());
    }
    if bytes.is_empty() {
        return Err("result_empty".into());
    }
    Ok(bytes)
}
