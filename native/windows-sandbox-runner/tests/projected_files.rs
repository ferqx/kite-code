//! Optional, isolated provider probe. No ProjFS import in a shipped binary.
#![cfg(windows)]
use std::{
    fs,
    mem::size_of,
    os::windows::ffi::OsStrExt,
    sync::atomic::{AtomicUsize, Ordering},
};
use windows::{
    core::{GUID, HRESULT, PCWSTR},
    Win32::Storage::ProjectedFileSystem::*,
};

static READS: AtomicUsize = AtomicUsize::new(0);
const CONTENT: &[u8] = b"module.exports = 42";
const MISSING: HRESULT = HRESULT(0x80070002u32 as i32);
const FAILURE: HRESULT = HRESULT(0x80004005u32 as i32);

unsafe extern "system" fn enumeration(_: *const PRJ_CALLBACK_DATA, _: *const GUID) -> HRESULT {
    HRESULT(0)
}
unsafe extern "system" fn list(
    _: *const PRJ_CALLBACK_DATA,
    _: *const GUID,
    _: PCWSTR,
    _: PRJ_DIR_ENTRY_BUFFER_HANDLE,
) -> HRESULT {
    HRESULT(0)
}
unsafe fn allowed(data: &PRJ_CALLBACK_DATA) -> bool {
    !data.FilePathName.is_null()
        && data
            .FilePathName
            .as_wide()
            .iter()
            .copied()
            .eq("entry.js".encode_utf16())
}
unsafe extern "system" fn placeholder(data: *const PRJ_CALLBACK_DATA) -> HRESULT {
    let data = &*data;
    if !allowed(data) {
        return MISSING;
    }
    let mut info = PRJ_PLACEHOLDER_INFO::default();
    info.FileBasicInfo.FileSize = CONTENT.len() as i64;
    info.FileBasicInfo.FileAttributes = 128;
    info.VersionInfo.ContentID[0] = 1;
    PrjWritePlaceholderInfo(
        data.NamespaceVirtualizationContext,
        data.FilePathName,
        &info,
        size_of::<PRJ_PLACEHOLDER_INFO>() as u32,
    )
    .map_or_else(|e| e.code(), |_| HRESULT(0))
}
unsafe extern "system" fn contents(
    data: *const PRJ_CALLBACK_DATA,
    offset: u64,
    length: u32,
) -> HRESULT {
    let data = &*data;
    if !allowed(data) {
        return MISSING;
    }
    if offset != 0 || length == 0 {
        return FAILURE;
    }
    let view = data.NamespaceVirtualizationContext;
    let buffer = PrjAllocateAlignedBuffer(view, CONTENT.len());
    if buffer.is_null() {
        return FAILURE;
    }
    std::ptr::copy_nonoverlapping(CONTENT.as_ptr(), buffer.cast(), CONTENT.len());
    let result = PrjWriteFileData(view, &data.DataStreamId, buffer, 0, CONTENT.len() as u32);
    PrjFreeAlignedBuffer(buffer);
    if result.is_ok() {
        READS.fetch_add(1, Ordering::SeqCst);
    }
    result.map_or_else(|e| e.code(), |_| HRESULT(0))
}

struct Mount(PRJ_NAMESPACE_VIRTUALIZATION_CONTEXT);
impl Drop for Mount {
    fn drop(&mut self) {
        unsafe { PrjStopVirtualizing(self.0) }
    }
}

#[test]
fn exact_file_is_hydrated_on_read_and_unmounted() {
    let mut id = [0; 16];
    getrandom::getrandom(&mut id).unwrap();
    let instance = GUID::from_u128(u128::from_le_bytes(id));
    let root =
        std::env::temp_dir().join(format!("kite-projection-{:032x}", u128::from_le_bytes(id)));
    fs::create_dir(&root).unwrap();
    let wide: Vec<u16> = root.as_os_str().encode_wide().chain([0]).collect();
    let path = PCWSTR(wide.as_ptr());
    let callbacks = PRJ_CALLBACKS {
        StartDirectoryEnumerationCallback: Some(enumeration),
        EndDirectoryEnumerationCallback: Some(enumeration),
        GetDirectoryEnumerationCallback: Some(list),
        GetPlaceholderInfoCallback: Some(placeholder),
        GetFileDataCallback: Some(contents),
        ..Default::default()
    };
    let file = root.join("entry.js");
    let result = std::panic::catch_unwind(|| {
        let mount = unsafe {
            PrjMarkDirectoryAsPlaceholder(path, PCWSTR::null(), None, &instance).unwrap();
            Mount(PrjStartVirtualizing(path, &callbacks, None, None).unwrap())
        };
        assert_eq!(
            fs::read(root.join("private.js")).unwrap_err().kind(),
            std::io::ErrorKind::NotFound
        );
        assert_eq!(READS.load(Ordering::SeqCst), 0);
        assert_eq!(fs::read(&file).unwrap(), CONTENT);
        assert!(READS.load(Ordering::SeqCst) > 0);
        drop(mount);
    });
    match fs::remove_file(&file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        other => other.unwrap(),
    }
    fs::remove_dir(&root).unwrap();
    if let Err(panic) = result {
        std::panic::resume_unwind(panic)
    }
}
