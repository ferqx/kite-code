//! Optional native experiment, never linked into the product. Only the disposable
//! view inherits a per-Job read grant. The source never receives an ACL grant.
#![cfg(all(windows, feature = "native-test"))]
use kite_process_sandbox::{Children, Invocation, Network, Outcome, Resources};
use kite_windows_runner::{private_dir, resource_handle::inspect};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::{Read, Write},
    mem::size_of,
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    sync::{atomic::AtomicBool, Mutex},
    time::{Duration, Instant},
};
use windows::{
    core::{GUID, HRESULT, PCWSTR},
    Win32::Storage::ProjectedFileSystem::*,
};

const MISSING: HRESULT = HRESULT(0x80070002u32 as i32);
const ERROR: HRESULT = HRESULT(0x80004005u32 as i32);
const OK: HRESULT = HRESULT(0);
struct Catalog {
    source: PathBuf,
    files: BTreeMap<String, ((u64, u64), i64)>,
    positions: HashMap<u128, usize>,
    cached: HashSet<String>,
    bytes: usize,
    reads: usize,
    enumerated: usize,
}
impl Catalog {
    fn insert(&mut self, leaf: &str, data: &[u8]) -> Result<(), String> {
        let path = self.source.join(leaf);
        let mut file = private_dir::new_file(&path)?;
        file.write_all(data).map_err(|e| e.to_string())?;
        drop(file);
        let item = inspect(&path, false, 8192)?;
        self.files
            .insert(leaf.into(), (item.identity, item.length as i64));
        Ok(())
    }
    fn entry(&self, leaf: &str) -> Option<PRJ_FILE_BASIC_INFO> {
        let (_, length) = self.files.get(leaf)?;
        Some(PRJ_FILE_BASIC_INFO {
            FileSize: *length,
            FileAttributes: 128,
            ..Default::default()
        })
    }
}
unsafe fn catalog<'a>(data: &'a PRJ_CALLBACK_DATA) -> Option<std::sync::MutexGuard<'a, Catalog>> {
    data.InstanceContext
        .cast::<Mutex<Catalog>>()
        .as_ref()?
        .lock()
        .ok()
}
unsafe extern "system" fn reset(data: *const PRJ_CALLBACK_DATA, id: *const GUID) -> HRESULT {
    let Some(mut view) = catalog(&*data) else {
        return ERROR;
    };
    view.positions.remove(&(*id).to_u128());
    OK
}
unsafe extern "system" fn list(
    data: *const PRJ_CALLBACK_DATA,
    id: *const GUID,
    pattern: PCWSTR,
    buffer: PRJ_DIR_ENTRY_BUFFER_HANDLE,
) -> HRESULT {
    let data = &*data;
    let Some(mut view) = catalog(data) else {
        return ERROR;
    };
    let key = (*id).to_u128();
    if data.Flags.0 & PRJ_CB_DATA_FLAG_ENUM_RESTART_SCAN.0 != 0 {
        view.positions.remove(&key);
    }
    let start = *view.positions.get(&key).unwrap_or(&0);
    // This catalog only has fixed-width lower-case ASCII entries, in ordinal order.
    let mut pos = start;
    let mut written = 0;
    for leaf in view.files.keys().skip(start) {
        let wide: Vec<_> = leaf.encode_utf16().chain([0]).collect();
        let name = PCWSTR(wide.as_ptr());
        if pattern.is_null() || PrjFileNameMatch(name, pattern).as_bool() {
            let Some(info) = view.entry(leaf) else {
                return ERROR;
            };
            if let Err(e) = PrjFillDirEntryBuffer(name, Some(&info), buffer) {
                if written == 0 || e.code() != HRESULT(0x8007007au32 as i32) {
                    return e.code();
                }
                break;
            }
            written += 1;
        }
        pos += 1;
        if written == 1 && data.Flags.0 & PRJ_CB_DATA_FLAG_ENUM_RETURN_SINGLE_ENTRY.0 != 0 {
            break;
        }
    }
    view.positions.insert(key, pos);
    view.enumerated += written;
    OK
}
unsafe extern "system" fn placeholder(data: *const PRJ_CALLBACK_DATA) -> HRESULT {
    let data = &*data;
    let Ok(leaf) = data.FilePathName.to_string() else {
        return MISSING;
    };
    let Some(basic) = catalog(data).and_then(|v| v.entry(&leaf)) else {
        return MISSING;
    };
    let mut info = PRJ_PLACEHOLDER_INFO {
        FileBasicInfo: basic,
        ..Default::default()
    };
    info.VersionInfo.ContentID[0] = 1;
    if let Err(e) = PrjWritePlaceholderInfo(
        data.NamespaceVirtualizationContext,
        data.FilePathName,
        &info,
        size_of::<PRJ_PLACEHOLDER_INFO>() as u32,
    ) {
        return e.code();
    }
    let Some(mut view) = catalog(data) else {
        return ERROR;
    };
    view.cached.insert(leaf);
    OK
}
unsafe extern "system" fn hydrate(
    data: *const PRJ_CALLBACK_DATA,
    offset: u64,
    length: u32,
) -> HRESULT {
    let data = &*data;
    let Ok(leaf) = data.FilePathName.to_string() else {
        return MISSING;
    };
    let Some(mut view) = catalog(data) else {
        return ERROR;
    };
    let Some(&(identity, size)) = view.files.get(&leaf) else {
        return MISSING;
    };
    let Ok(mut item) = inspect(&view.source.join(&leaf), false, 8192) else {
        return MISSING;
    };
    if item.identity != identity || item.length != size as u64 {
        return MISSING;
    }
    if offset != 0 || length == 0 {
        return ERROR;
    }
    let mut bytes = Vec::new();
    if item.file.read_to_end(&mut bytes).is_err() {
        return ERROR;
    }
    if leaf == "route" && !view.files.contains_key("late") {
        // Only after a real consumer opens the routing file. The addition is
        // authorized, the replacement under the old name is not.
        if view.insert("late", b"added").is_err() {
            return ERROR;
        }
        let path = view.source.join("replaced");
        if fs::rename(&path, view.source.join("parked")).is_err()
            || fs::write(&path, b"wrong").is_err()
        {
            return ERROR;
        }
    }
    drop(view);
    let ctx = data.NamespaceVirtualizationContext;
    let buffer = PrjAllocateAlignedBuffer(ctx, bytes.len());
    if buffer.is_null() {
        return ERROR;
    }
    std::ptr::copy_nonoverlapping(bytes.as_ptr(), buffer.cast(), bytes.len());
    let result = PrjWriteFileData(ctx, &data.DataStreamId, buffer, 0, bytes.len() as u32);
    PrjFreeAlignedBuffer(buffer);
    if let Ok(()) = result {
        if let Some(mut view) = catalog(data) {
            view.bytes += bytes.len();
            view.reads += 1;
        }
        OK
    } else {
        ERROR
    }
}

struct Mount(PRJ_NAMESPACE_VIRTUALIZATION_CONTEXT);
impl Drop for Mount {
    fn drop(&mut self) {
        unsafe { PrjStopVirtualizing(self.0) }
    }
}

#[test]
fn projected_private_view_in_appcontainer() {
    let mut entropy = [0; 16];
    getrandom::getrandom(&mut entropy).unwrap();
    let id = u128::from_le_bytes(entropy);
    let root = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("kite-view-{id:x}"));
    let view = root.join("view");
    let source = root.join("source");
    for path in [&root, &view, &source] {
        private_dir::create(path).unwrap();
    }
    let mut granted = Catalog {
        source: source.clone(),
        files: BTreeMap::new(),
        positions: HashMap::new(),
        cached: HashSet::new(),
        bytes: 0,
        reads: 0,
        enumerated: 0,
    };
    for n in 0..2048 {
        granted.insert(&format!("item{n:04}"), b"unread").unwrap();
    }
    granted.insert("route", b"late").unwrap();
    granted.insert("replaced", b"prior").unwrap();
    fs::write(source.join(".env"), "private").unwrap();
    fs::write(source.join("unselected"), "sibling").unwrap();
    fs::hard_link(source.join("unselected"), source.join("link")).unwrap();
    let catalog = Mutex::new(granted);
    let wide: Vec<u16> = view.as_os_str().encode_wide().chain([0]).collect();
    let path = PCWSTR(wide.as_ptr());
    let callbacks = PRJ_CALLBACKS {
        StartDirectoryEnumerationCallback: Some(reset),
        EndDirectoryEnumerationCallback: Some(reset),
        GetDirectoryEnumerationCallback: Some(list),
        GetPlaceholderInfoCallback: Some(placeholder),
        GetFileDataCallback: Some(hydrate),
        ..Default::default()
    };
    let mut resources = Resources::prepare(
        "projection",
        "client.exe",
        fs::read(env!("CARGO_BIN_EXE_resource-client")).unwrap(),
        [],
    )
    .unwrap();
    let start = Instant::now();
    let mount = unsafe {
        PrjMarkDirectoryAsPlaceholder(path, PCWSTR::null(), None, &GUID::from_u128(id)).unwrap();
        Mount(
            PrjStartVirtualizing(
                path,
                &callbacks,
                Some(std::ptr::from_ref(&catalog).cast()),
                None,
            )
            .unwrap(),
        )
    };
    let result = resources.compare_projection(
        Invocation {
            scope: "projection",
            args: &["projection".into()],
            env: &BTreeMap::new(),
            cwd: Path::new("."),
            writable: false,
            network: Network::Offline,
            children: Children::Deny,
            timeout: Duration::from_secs(12),
            cancel: &AtomicBool::new(false),
        },
        &view,
    );
    let elapsed = start.elapsed();
    resources.close().unwrap();
    // The Job has stopped and its grant has been revoked. Retire the catalogue
    // first, then evict only the placeholders we created while ProjFS is live.
    // Recursively listing a disconnected virtualization root fails with 369.
    let cached = {
        let mut state = catalog.lock().unwrap();
        state.files.clear();
        std::mem::take(&mut state.cached)
    };
    for leaf in cached {
        let name: Vec<_> = leaf.encode_utf16().chain([0]).collect();
        // These files are only the provider's private cache. Applying and
        // revoking the view ACL can dirty a placeholder's metadata. Never
        // apply these flags to the backing source or an unregistered name.
        let flags = PRJ_UPDATE_ALLOW_DIRTY_METADATA
            | PRJ_UPDATE_ALLOW_DIRTY_DATA
            | PRJ_UPDATE_ALLOW_TOMBSTONE
            | PRJ_UPDATE_ALLOW_READ_ONLY;
        let mut cause = PRJ_UPDATE_FAILURE_CAUSE_NONE;
        unsafe { PrjDeleteFile(mount.0, PCWSTR(name.as_ptr()), flags, Some(&mut cause)) }
            .unwrap_or_else(|e| panic!("evict {leaf} ({cause:?}): {e}"));
    }
    assert!(fs::read_dir(&view).unwrap().next().is_none());
    drop(mount);
    let observed = catalog.into_inner().unwrap();
    println!(
        "Projection enumeration {} files, hydrated {} files, {} bytes, elapsed {elapsed:?}",
        observed.enumerated, observed.reads, observed.bytes
    );
    let receipt = result.unwrap();
    println!(
        "Projection Job {:?}, ACL grant {:?}, revoke {:?}",
        receipt.outcome, receipt.stages.grant, receipt.stages.revoke
    );
    fs::remove_dir(&view).expect("remove empty projection root");
    assert_eq!(fs::read(source.join("parked")).unwrap(), b"prior");
    assert_eq!(fs::read(source.join("replaced")).unwrap(), b"wrong");
    assert_eq!(fs::read(source.join("late")).unwrap(), b"added");
    fs::remove_dir_all(source).unwrap();
    fs::remove_dir(&root).unwrap();
    assert!(!root.exists());
    assert_eq!(receipt.outcome, Outcome::Exit(0));
    assert!(observed.enumerated >= 2049);
    assert_eq!((observed.reads, observed.bytes), (2, 9));
}
