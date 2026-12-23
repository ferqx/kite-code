//! Pin a private directory or a bounded ordinary file for the lifetime of a resource grant.
use std::{
    fs::{File, OpenOptions},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::Path,
};
use windows::Win32::{
    Foundation::HANDLE,
    Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        FILE_SHARE_WRITE,
    },
};

const INVALID: &str = "project_store_invalid";
pub fn checked_file(path: &Path, dir: bool, maximum: u64) -> Result<File, String> {
    let handle = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0 | if dir { FILE_SHARE_WRITE.0 } else { 0 })
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0 | FILE_FLAG_BACKUP_SEMANTICS.0)
        .open(path)
        .map_err(|_| INVALID)?;
    let meta = handle.metadata().map_err(|_| INVALID)?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
        || (if dir { !meta.is_dir() } else { !meta.is_file() })
    {
        return Err(INVALID.into());
    }
    if !dir {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(HANDLE(handle.as_raw_handle()), &mut info) }
            .map_err(|_| INVALID)?;
        if info.nNumberOfLinks != 1 || meta.len() > maximum {
            return Err(INVALID.into());
        }
    }
    crate::private_dir::verify(&handle, false)?;
    Ok(handle)
}
