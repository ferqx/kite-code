//! Publish a complete, host-rebuilt output directory, only if absent.
use crate::fail;
use napi::Result;
use napi_derive::napi;
use std::{
    ffi::CString,
    fs::File,
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
};

fn pinned(dir: &[String]) -> Result<File> {
    let [path, dev, ino] = dir else {
        return Err(fail("project_conflict"));
    };
    let fd = File::options()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(path)
        .map_err(|_| fail("project_conflict"))?;
    let meta = fd.metadata().map_err(|_| fail("project_conflict"))?;
    if meta.dev().to_string() != *dev || meta.ino().to_string() != *ino {
        return Err(fail("project_conflict"));
    }
    Ok(fd)
}

#[napi]
pub fn publish_build_directory(
    stage: Vec<String>,
    workspace: Vec<String>,
    name: String,
) -> Result<()> {
    if !matches!(name.as_str(), "dist" | "build" | "out") {
        return Err(fail("project_change_unsupported"));
    }
    let from = pinned(&stage)?;
    let to = pinned(&workspace)?;
    let leaf = CString::new(name).map_err(|_| fail("project_change_unsupported"))?;
    // Both directory descriptors remain open for the no-replace operation.
    if unsafe {
        libc::renameatx_np(
            from.as_raw_fd(),
            leaf.as_ptr(),
            to.as_raw_fd(),
            leaf.as_ptr(),
            libc::RENAME_EXCL,
        )
    } != 0
    {
        return Err(fail("project_conflict"));
    }
    to.sync_all().map_err(|_| fail("project_outcome_unknown"))
}
