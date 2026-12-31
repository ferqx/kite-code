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
    // The caller applies task policy. The native operation accepts one
    // ordinary leaf, relative to both pinned directory handles.
    if name.is_empty() || name.starts_with('.') || name.contains(['/', '\\']) {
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

/// Roll back only an empty directory that still belongs to this publication.
#[napi]
pub fn remove_empty_project_directory(
    parent: Vec<String>,
    name: String,
    identity: Vec<String>,
) -> Result<()> {
    if name.is_empty() || name.starts_with('.') || name.contains(['/', '\\']) {
        return Err(fail("project_conflict"));
    }
    let dir = pinned(&parent)?;
    let leaf = CString::new(name).map_err(|_| fail("project_conflict"))?;
    let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
    if unsafe {
        libc::fstatat(
            dir.as_raw_fd(),
            leaf.as_ptr(),
            stat.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } != 0
    {
        return Err(fail("project_conflict"));
    }
    let stat = unsafe { stat.assume_init() };
    if stat.st_mode & libc::S_IFMT != libc::S_IFDIR
        || identity != [stat.st_dev.to_string(), stat.st_ino.to_string()]
    {
        return Err(fail("project_conflict"));
    }
    if unsafe { libc::unlinkat(dir.as_raw_fd(), leaf.as_ptr(), libc::AT_REMOVEDIR) } != 0 {
        return Err(fail("project_conflict"));
    }
    dir.sync_all().map_err(|_| fail("project_outcome_unknown"))
}
