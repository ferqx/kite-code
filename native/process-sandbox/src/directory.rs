//! A whole-directory grant is constructed only by the host that already
//! authorized every descendant. It never changes an existing host DACL.
use super::*;

pub struct ReadDirectory {
    scope: String,
    path: PathBuf,
    original: File,
    #[cfg_attr(windows, allow(dead_code))]
    protected: Vec<PathBuf>,
}
impl ReadDirectory {
    pub fn capture(scope: &str, path: &Path, protected: &[PathBuf]) -> Result<Self> {
        if !cfg!(target_os = "macos") {
            return Err("direct_directory_unavailable".into());
        }
        if scope.is_empty()
            || !path.is_absolute()
            || path.parent().is_none()
            || path.canonicalize().map_err(ioerr)?.as_os_str() != path.as_os_str()
            || protected
                .iter()
                .any(|p| !p.is_absolute() || path.starts_with(p) || p.starts_with(path))
        {
            return Err("directory_scope_denied".into());
        }
        let original = backend::pin(path, true)?;
        let grant = Self {
            scope: scope.to_owned(),
            path: path.to_owned(),
            original,
            protected: protected.to_vec(),
        };
        grant.check(scope)?;
        Ok(grant)
    }
    pub(crate) fn check(&self, scope: &str) -> Result<&Path> {
        if self.scope != scope
            || self.path.canonicalize().map_err(ioerr)? != self.path
            || backend::identity(&backend::pin(&self.path, true)?)?
                != backend::identity(&self.original)?
        {
            return Err("directory_identity_changed".into());
        }
        #[cfg(target_os = "macos")]
        for protected in &self.protected {
            use std::os::unix::fs::MetadataExt;
            let identity = |p: &Path| -> Result<_> {
                let m = p.metadata().map_err(ioerr)?;
                Ok((m.dev(), m.ino()))
            };
            let target = protected.canonicalize().map_err(ioerr)?;
            let denied = identity(&target)?;
            let admitted = backend::identity(&self.original)?;
            for ancestor in self.path.ancestors() {
                if identity(ancestor)? == denied {
                    return Err("directory_scope_denied".into());
                }
            }
            for ancestor in target.ancestors() {
                if identity(ancestor)? == admitted {
                    return Err("directory_scope_denied".into());
                }
            }
        }
        Ok(&self.path)
    }
}

/// A host-created overwrite-only slot. Never rely on the child's default
/// owner or publish a file created by replacement of the admitted object.
pub(crate) struct OutputSlot {
    path: PathBuf,
    identity: (u64, u64),
    marker: String,
}
impl OutputSlot {
    pub fn create(root: &Path, name: &str) -> Result<Self> {
        let path = root.join(name);
        #[cfg(windows)]
        let mut file = kite_windows_runner::private_dir::new_file(&path)?;
        #[cfg(unix)]
        let mut file = File::create_new(&path).map_err(ioerr)?;
        let marker = nonce()?;
        file.write_all(marker.as_bytes()).map_err(ioerr)?;
        Ok(Self {
            path,
            identity: backend::identity(&file)?,
            marker,
        })
    }
    pub fn collect(self, cancel: &AtomicBool) -> Result<Vec<u8>> {
        let mut file = backend::pin(&self.path, false)?;
        if backend::identity(&file)? != self.identity {
            return Err("result_changed".into());
        }
        #[cfg(target_os = "macos")]
        let original = backend::stamp(&file)?;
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
            || backend::identity(&file)? != backend::identity(&backend::pin(&self.path, false)?)?
        {
            return Err("result_changed".into());
        }
        #[cfg(target_os = "macos")]
        if original != backend::stamp(&file)? {
            return Err("result_changed".into());
        }
        if bytes
            .windows(self.marker.len())
            .any(|part| part == self.marker.as_bytes())
        {
            return Err("result_not_overwritten".into());
        }
        Ok(bytes)
    }
}
