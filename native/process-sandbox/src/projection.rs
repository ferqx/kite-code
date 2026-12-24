//! Per-Job read-only ProjFS view. The original image is launched in place.
//! Only the empty, disposable view inherits a read grant. The provider never
//! accepts a guest-supplied absolute path or follows a link into another tree.
mod api;
use super::{ioerr, system_image::directory_member, PrivateDir, Result};
use api::Api;
use kite_windows_runner::resource_handle::{inspect, VerifiedHandle};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Seek, SeekFrom},
    mem::size_of,
    os::windows::{ffi::OsStrExt, fs::MetadataExt, io::AsRawHandle},
    path::{Path, PathBuf},
    ptr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, MutexGuard,
    },
};
use windows::{
    core::{GUID, HRESULT, PCWSTR},
    Win32::{
        Foundation::HANDLE,
        Storage::{
            FileSystem::{
                GetFinalPathNameByHandleW, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_HIDDEN,
                FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SYSTEM,
                FILE_NAME_NORMALIZED,
            },
            ProjectedFileSystem::*,
        },
    },
};

const MISSING: HRESULT = HRESULT(0x80070002u32 as i32);
const ERROR: HRESULT = HRESULT(0x80004005u32 as i32);
const OK: HRESULT = HRESULT(0);
const LIMIT: u64 = 384 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq)]
struct Item {
    id: (u64, u64),
    size: u64,
    dir: bool,
}
impl Item {
    fn info(self) -> PRJ_FILE_BASIC_INFO {
        PRJ_FILE_BASIC_INFO {
            IsDirectory: self.dir.into(),
            FileSize: self.size as i64,
            FileAttributes: if self.dir {
                FILE_ATTRIBUTE_DIRECTORY
            } else {
                FILE_ATTRIBUTE_NORMAL
            }
            .0,
            ..Default::default()
        }
    }
}
struct Page {
    items: Vec<(Vec<u16>, Item)>,
    next: usize,
}
struct Catalog<'a> {
    api: &'static Api,
    root: PathBuf,
    selection: Vec<PathBuf>,
    seen: HashMap<PathBuf, Item>,
    pages: HashMap<u128, Page>,
    cached: HashSet<String>,
    loaded: HashSet<String>,
    bytes: u64,
    closed: bool,
    cancel: &'a AtomicBool,
}
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}
// GetFinalPathNameByHandle expands 8.3 aliases. Apply the component rules to
// the opened name too, including for intermediate directories.
fn canonical_name(item: &VerifiedHandle, name: &str) -> bool {
    let mut buffer = [0u16; 4096];
    let n = unsafe {
        GetFinalPathNameByHandleW(
            HANDLE(item.file.as_raw_handle()),
            &mut buffer,
            FILE_NAME_NORMALIZED,
        )
    } as usize;
    if n == 0 || n >= buffer.len() {
        return false;
    }
    let leaf = buffer[..n]
        .rsplit(|v| *v == b'\\' as u16)
        .next()
        .unwrap_or_default();
    String::from_utf16(leaf).is_ok_and(|s| s.eq_ignore_ascii_case(name))
}
impl Catalog<'_> {
    fn active(&self) -> bool {
        !self.closed && !self.cancel.load(Ordering::Acquire)
    }
    // The caller pins the parent while opening a child. Both direct lookups
    // and directory scans record the same identity for a Windows name.
    fn child(&mut self, path: &Path, dir: bool) -> Option<(VerifiedHandle, Item)> {
        let name = path.file_name()?.to_str()?;
        if !directory_member(name) {
            return None;
        }
        let handle = inspect(path, dir, LIMIT).ok()?;
        let attrs = handle.file.metadata().ok()?.file_attributes();
        if attrs & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM | FILE_ATTRIBUTE_REPARSE_POINT).0
            != 0
            || !canonical_name(&handle, name)
        {
            return None;
        }
        let item = Item {
            id: handle.identity,
            size: if dir { 0 } else { handle.length },
            dir,
        };
        let key = PathBuf::from(path.to_str()?.to_ascii_lowercase());
        if *self.seen.entry(key).or_insert(item) != item {
            return None;
        }
        Some((handle, item))
    }
    fn open(&mut self, relative: &str) -> Option<(VerifiedHandle, Item)> {
        if !self.active()
            || relative.is_empty()
            || relative.split('\\').count() > 32
            || !relative.split('\\').all(directory_member)
        {
            return None;
        }
        let key = Path::new(relative);
        if !self
            .selection
            .iter()
            .any(|s| key.starts_with(s) || s.starts_with(key))
        {
            return None;
        }
        let mut path = self.root.clone();
        let mut parents = Vec::new();
        let mut names = relative.split('\\').peekable();
        while let Some(name) = names.next() {
            path.push(name);
            if names.peek().is_none() {
                let dir = path.symlink_metadata().ok()?.is_dir();
                return self.child(&path, dir);
            }
            parents.push(self.child(&path, true)?.0);
        }
        None
    }
    fn enumerate(&mut self, relative: &str, pattern: PCWSTR) -> Option<Page> {
        let parent = Path::new(relative);
        let mut items = Vec::new();
        let api = self.api;
        let matches = |name: &[u16]| {
            pattern.is_null() || unsafe { (api.matches)(PCWSTR(name.as_ptr()), pattern) }.as_bool()
        };
        if self.selection.iter().any(|s| parent.starts_with(s)) {
            let (_pin, item) = self.open(relative)?;
            if !item.dir {
                return None;
            }
            // One pinned parent per scan. Open only the matching leaf and
            // discard its handle as soon as ownership and identity are known.
            for entry in fs::read_dir(self.root.join(parent)).ok()? {
                if !self.active() {
                    return None;
                }
                let entry = entry.ok()?;
                let name = entry.file_name();
                let Some(name) = name.to_str() else {
                    continue;
                };
                let filename = wide(name);
                if !matches(&filename) {
                    continue;
                }
                let dir = entry.file_type().ok()?.is_dir();
                if let Some((_, item)) = self.child(&entry.path(), dir) {
                    items.push((filename, item));
                }
            }
        } else {
            // Only synthesize the selected ancestors. Never enumerate the workspace.
            let children = self
                .selection
                .iter()
                .filter_map(|s| {
                    s.strip_prefix(parent)
                        .ok()?
                        .iter()
                        .next()?
                        .to_str()
                        .map(str::to_owned)
                })
                .collect::<HashSet<_>>();
            for name in children {
                let filename = wide(&name);
                if !matches(&filename) {
                    continue;
                }
                let full = parent.join(name);
                if let Some((_, item)) = full.to_str().and_then(|s| self.open(s)) {
                    items.push((filename, item));
                }
            }
        }
        items.sort_unstable_by(|(a, _), (b, _)| unsafe {
            (self.api.compare)(PCWSTR(a.as_ptr()), PCWSTR(b.as_ptr())).cmp(&0)
        });
        Some(Page { items, next: 0 })
    }
}

// The boxed context remains at a stable address until PrjStopVirtualizing
// has drained callbacks. No callback retains a guest buffer or starts async work.
unsafe fn catalog<'a>(data: &'a PRJ_CALLBACK_DATA) -> Option<MutexGuard<'a, Catalog<'a>>> {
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
    view.pages.remove(&(*id).to_u128());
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
    if !view.active() {
        return OK;
    }
    let key = (*id).to_u128();
    if data.Flags.0 & PRJ_CB_DATA_FLAG_ENUM_RESTART_SCAN.0 != 0 || !view.pages.contains_key(&key) {
        let Ok(dir) = data.FilePathName.to_string() else {
            return MISSING;
        };
        let Some(page) = view.enumerate(&dir, pattern) else {
            return MISSING;
        };
        view.pages.insert(key, page);
    }
    let api = view.api;
    let Some(page) = view.pages.get_mut(&key) else {
        return ERROR;
    };
    let start = page.next;
    while let Some((name, item)) = page.items.get(page.next) {
        let result = (api.fill)(PCWSTR(name.as_ptr()), &item.info(), buffer);
        if result.is_err() {
            if page.next == start || result != HRESULT(0x8007007au32 as i32) {
                return result;
            }
            break;
        }
        page.next += 1;
        if data.Flags.0 & PRJ_CB_DATA_FLAG_ENUM_RETURN_SINGLE_ENTRY.0 != 0 {
            break;
        }
    }
    OK
}
unsafe extern "system" fn placeholder(data: *const PRJ_CALLBACK_DATA) -> HRESULT {
    let data = &*data;
    let Ok(leaf) = data.FilePathName.to_string() else {
        return MISSING;
    };
    let Some(mut view) = catalog(data) else {
        return ERROR;
    };
    let Some((_pin, item)) = view.open(&leaf) else {
        return MISSING;
    };
    let mut info = PRJ_PLACEHOLDER_INFO {
        FileBasicInfo: item.info(),
        ..Default::default()
    };
    info.VersionInfo.ContentID[..8].copy_from_slice(&item.id.1.to_le_bytes());
    let api = view.api;
    drop(view);
    let result = (api.placeholder)(
        data.NamespaceVirtualizationContext,
        data.FilePathName,
        &info,
        size_of::<PRJ_PLACEHOLDER_INFO>() as u32,
    );
    if result.is_ok() {
        let Some(mut view) = catalog(data) else {
            return ERROR;
        };
        view.cached.insert(leaf);
    }
    result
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
    let Some((mut file, item)) = view.open(&leaf) else {
        return MISSING;
    };
    if item.dir || offset >= item.size || length == 0 {
        return ERROR;
    }
    let amount = (item.size - offset).min(u64::from(length));
    if amount > LIMIT - view.bytes {
        return ERROR;
    }
    view.bytes += amount;
    let api = view.api;
    let cancel = view.cancel;
    drop(view);
    if file.file.seek(SeekFrom::Start(offset)).is_err() {
        return ERROR;
    }
    let ctx = data.NamespaceVirtualizationContext;
    let capacity = amount.min(1024 * 1024) as usize;
    let buffer = (api.allocate)(ctx, capacity);
    if buffer.is_null() {
        return ERROR;
    }
    let mut pos = offset;
    let mut result = OK;
    while pos < offset + amount {
        let n = (offset + amount - pos).min(capacity as u64) as usize;
        if cancel.load(Ordering::Acquire)
            || file
                .file
                .read_exact(std::slice::from_raw_parts_mut(buffer.cast(), n))
                .is_err()
        {
            result = ERROR;
            break;
        }
        result = (api.write)(ctx, &data.DataStreamId, buffer, pos, n as u32);
        if result.is_err() {
            break;
        }
        pos += n as u64;
    }
    (api.free)(buffer);
    if result.is_ok() {
        let Some(mut view) = catalog(data) else {
            return ERROR;
        };
        view.loaded.insert(leaf);
    }
    result
}

pub(super) struct View<'a> {
    work: PrivateDir,
    state: Box<Mutex<Catalog<'a>>>,
    api: &'static Api,
}
pub(super) struct Mount<'a, 'stop> {
    view: &'a View<'stop>,
    context: PRJ_NAMESPACE_VIRTUALIZATION_CONTEXT,
}
pub(super) fn available() -> bool {
    api::load().is_some()
}
impl<'a> View<'a> {
    pub fn new(root: &Path, selection: Vec<PathBuf>, cancel: &'a AtomicBool) -> Result<Self> {
        let api = api::load().ok_or("projection_unavailable")?;
        Ok(Self {
            work: PrivateDir::new()?,
            api,
            state: Box::new(Mutex::new(Catalog {
                root: root.to_owned(),
                selection,
                api,
                cancel,
                seen: HashMap::new(),
                pages: HashMap::new(),
                cached: HashSet::new(),
                loaded: HashSet::new(),
                bytes: 0,
                closed: false,
            })),
        })
    }
    pub fn path(&self) -> &Path {
        &self.work.0
    }
    pub fn start(&self) -> Result<Mount<'_, 'a>> {
        let path: Vec<_> = self.path().as_os_str().encode_wide().chain([0]).collect();
        let root = PCWSTR(path.as_ptr());
        let callbacks = PRJ_CALLBACKS {
            StartDirectoryEnumerationCallback: Some(reset),
            EndDirectoryEnumerationCallback: Some(reset),
            GetDirectoryEnumerationCallback: Some(list),
            GetPlaceholderInfoCallback: Some(placeholder),
            GetFileDataCallback: Some(hydrate),
            ..Default::default()
        };
        let mut random = [0; 16];
        getrandom::getrandom(&mut random).map_err(|_| "random_unavailable")?;
        let id = GUID::from_u128(u128::from_le_bytes(random));
        let mut ctx = PRJ_NAMESPACE_VIRTUALIZATION_CONTEXT::default();
        unsafe {
            let marked = (self.api.mark)(root, PCWSTR::null(), ptr::null(), &id);
            if marked.is_err() {
                return Err(format!("projection_mark:{marked:?}"));
            }
            let started = (self.api.start)(
                root,
                &callbacks,
                ptr::from_ref(self.state.as_ref()).cast(),
                ptr::null(),
                &mut ctx,
            );
            if started.is_err() {
                return Err(format!("projection_start:{started:?}"));
            }
        }
        Ok(Mount {
            view: self,
            context: ctx,
        })
    }
    pub fn close(mut self) -> Result<(usize, usize, usize)> {
        // A disconnected projection cannot be enumerated recursively.
        fs::remove_dir(self.path()).map_err(|_| "projection_cleanup_unknown")?;
        self.work.0.clear();
        let state = self
            .state
            .lock()
            .map_err(|_| "projection_cleanup_unknown")?;
        Ok((state.seen.len(), state.loaded.len(), state.bytes as usize))
    }
}
impl Mount<'_, '_> {
    pub fn retire(&self) -> Result<()> {
        let mut cached: Vec<_> = {
            let mut state = self
                .view
                .state
                .lock()
                .map_err(|_| "projection_cleanup_unknown")?;
            state.closed = true;
            state.pages.clear();
            state.cached.drain().collect()
        };
        cached.sort_unstable_by_key(|leaf| std::cmp::Reverse(leaf.matches('\\').count()));
        // Evict only this provider's cache, children first, before disconnect.
        let flags = PRJ_UPDATE_ALLOW_DIRTY_METADATA
            | PRJ_UPDATE_ALLOW_DIRTY_DATA
            | PRJ_UPDATE_ALLOW_TOMBSTONE
            | PRJ_UPDATE_ALLOW_READ_ONLY;
        for leaf in cached {
            let name = wide(&leaf);
            let mut cause = PRJ_UPDATE_FAILURE_CAUSE_NONE;
            let result = unsafe {
                (self.view.api.delete)(self.context, PCWSTR(name.as_ptr()), flags, &mut cause)
            };
            if result.is_err() && result != MISSING {
                return Err(format!("projection_cleanup_unknown:{result:?}:{cause:?}"));
            }
        }
        if fs::read_dir(self.view.path())
            .map_err(ioerr)?
            .next()
            .is_some()
        {
            return Err("projection_cleanup_unknown".into());
        }
        Ok(())
    }
}
impl Drop for Mount<'_, '_> {
    fn drop(&mut self) {
        if self.view.state.lock().is_ok_and(|s| !s.closed) {
            let _ = self.retire();
        }
        unsafe { (self.view.api.stop)(self.context) }
    }
}
