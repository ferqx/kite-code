//! The Files addon must also load on Windows installations without ProjFS.
//! Import only ABI types statically. Keep the System32 module for the lifetime
//! of its function pointers, including the last synchronous provider callback.
use std::{ffi::c_void, sync::OnceLock};
use windows::{
    core::{w, GUID, HRESULT, PCSTR, PCWSTR},
    Win32::{
        Foundation::BOOLEAN,
        Storage::ProjectedFileSystem::*,
        System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32},
    },
};
type Context = PRJ_NAMESPACE_VIRTUALIZATION_CONTEXT;
macro_rules! bindings {
    ($($field:ident: $symbol:ident($($arg:ty),*) -> $out:ty;)*) => {
        pub(super) struct Api {
            $(pub(super) $field: unsafe extern "system" fn($($arg),*) -> $out,)*
        }
        pub(super) fn load() -> Option<&'static Api> {
            static API: OnceLock<Option<Api>> = OnceLock::new();
            API.get_or_init(|| unsafe {
                let dll = LoadLibraryExW(w!("ProjectedFSLib.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).ok()?;
                Some(Api {
                    $($field: std::mem::transmute::<unsafe extern "system" fn() -> isize,
                        unsafe extern "system" fn($($arg),*) -> $out>(
                            GetProcAddress(dll, PCSTR(concat!(stringify!($symbol), "\0").as_ptr()))?
                        ),)*
                })
            }).as_ref()
        }
    };
}
bindings! {
    mark: PrjMarkDirectoryAsPlaceholder(PCWSTR, PCWSTR, *const PRJ_PLACEHOLDER_VERSION_INFO, *const GUID) -> HRESULT;
    start: PrjStartVirtualizing(PCWSTR, *const PRJ_CALLBACKS, *const c_void, *const PRJ_STARTVIRTUALIZING_OPTIONS, *mut Context) -> HRESULT;
    stop: PrjStopVirtualizing(Context) -> ();
    compare: PrjFileNameCompare(PCWSTR, PCWSTR) -> i32;
    matches: PrjFileNameMatch(PCWSTR, PCWSTR) -> BOOLEAN;
    fill: PrjFillDirEntryBuffer(PCWSTR, *const PRJ_FILE_BASIC_INFO, PRJ_DIR_ENTRY_BUFFER_HANDLE) -> HRESULT;
    placeholder: PrjWritePlaceholderInfo(Context, PCWSTR, *const PRJ_PLACEHOLDER_INFO, u32) -> HRESULT;
    allocate: PrjAllocateAlignedBuffer(Context, usize) -> *mut c_void;
    free: PrjFreeAlignedBuffer(*const c_void) -> ();
    write: PrjWriteFileData(Context, *const GUID, *const c_void, u64, u32) -> HRESULT;
    delete: PrjDeleteFile(Context, PCWSTR, PRJ_UPDATE_TYPES, *mut PRJ_UPDATE_FAILURE_CAUSES) -> HRESULT;
}
