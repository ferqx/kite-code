//! Exclusive checkout of a host-created private dependency directory. Never
//! accept an absolute path, a link or a reusable AppContainer identity.
use kite_windows_runner::sha256_reader;
use std::{
    fs::{self, File, OpenOptions},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
};
use windows::Win32::{
    Foundation::HANDLE,
    Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        FILE_SHARE_WRITE,
    },
};

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Lease {
    id: String,
    digest: String,
    pub hit: bool,
    count: usize,
    bytes: u64,
}

const INVALID: &str = "project_store_invalid";
fn pin(path: &Path, dir: bool) -> Result<File, String> {
    checked_file(path, dir, 12 * 1024 * 1024)
}
fn checked_file(path: &Path, dir: bool, maximum: u64) -> Result<File, String> {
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
    Ok(handle)
}

pub struct Checkout {
    _base: File,
    saved: PathBuf,
    live: PathBuf,
    pins: Vec<File>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Image {
    id: String,
    pub hit: bool,
}

impl Image {
    pub fn checkout(&self, bin: &Path) -> Result<Checkout, String> {
        if self.id.len() != 32 || !self.id.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(INVALID.into());
        }
        let base = std::env::temp_dir().join(format!("kite-runtime-{}", self.id));
        let mut entry = Checkout {
            _base: pin(&base, true)?,
            saved: base.join("node.exe"),
            live: bin.join("node.exe"),
            pins: Vec::new(),
        };
        if self.hit {
            // Move only this file, never adjacent libraries or a previous
            // directory ACL. Pin against writes until the new SID is gone.
            fs::rename(&entry.saved, &entry.live).map_err(|_| "runtime_store_take")?;
            entry.pins.push(checked_file(&entry.live, false, u64::MAX)?);
        }
        Ok(entry)
    }
}
impl Lease {
    pub fn checkout(&self, work: &Path, modules: usize) -> Result<Checkout, String> {
        if self.id.len() != 32
            || !self.id.bytes().all(|c| c.is_ascii_hexdigit())
            || self.count < 128
            || self.count > 12000
            || self.bytes > 128 * 1024 * 1024
            || (self.hit && modules > 12000 - self.count)
            || (!self.hit && modules <= self.count)
        {
            return Err(INVALID.into());
        }
        let base = std::env::temp_dir().join(format!("kite-deps-{}", self.id));
        let mut entry = Checkout {
            _base: pin(&base, true)?,
            saved: base.join("node_modules"),
            live: work.join("node_modules"),
            pins: Vec::new(),
        };
        if self.hit {
            // The destination is new and private. Check the complete moved
            // tree before adding any SID. Keep pins until revocation.
            fs::rename(&entry.saved, &entry.live).map_err(|_| "project_store_take")?;
            let mut pending = vec![(entry.live.clone(), String::new(), 0)];
            let mut records = Vec::new();
            let mut bytes = 0;
            while let Some((dir, prefix, depth)) = pending.pop() {
                if depth > 32 {
                    return Err(INVALID.into());
                }
                entry.pins.push(pin(&dir, true)?);
                let mut any = false;
                for child in fs::read_dir(&dir).map_err(|_| INVALID)? {
                    any = true;
                    let child = child.map_err(|_| INVALID)?;
                    if entry.pins.len() + pending.len() > 30000 {
                        return Err(INVALID.into());
                    }
                    let name = child.file_name().into_string().map_err(|_| INVALID)?;
                    if name.starts_with('.')
                        || name.contains([':', '/', '\\'])
                        || name.ends_with([' ', '.'])
                    {
                        return Err(INVALID.into());
                    }
                    let relative = format!("{prefix}{name}");
                    if child.file_type().map_err(|_| INVALID)?.is_dir() {
                        pending.push((child.path(), format!("{relative}/"), depth + 1));
                    } else {
                        let file = pin(&child.path(), false)?;
                        bytes += file.metadata().map_err(|_| INVALID)?.len();
                        if records.len() >= self.count || bytes > self.bytes {
                            return Err(INVALID.into());
                        }
                        let hash = sha256_reader(&file).map_err(|_| INVALID)?;
                        let encoded: String =
                            relative.bytes().map(|b| format!("{b:02x}")).collect();
                        records.push(format!("{encoded}:{hash}\n"));
                        entry.pins.push(file);
                    }
                }
                if !any {
                    return Err(INVALID.into());
                }
            }
            records.sort_unstable();
            if records.len() != self.count
                || bytes != self.bytes
                || sha256_reader(records.concat().as_bytes()).map_err(|_| INVALID)? != self.digest
            {
                return Err(INVALID.into());
            }
        }
        Ok(entry)
    }
}
impl Checkout {
    pub fn put_back(mut self) -> Result<(), String> {
        self.pins.clear();
        for delay in [0, 25, 75, 150, 300, 600] {
            if delay > 0 {
                std::thread::sleep(std::time::Duration::from_millis(delay));
            }
            match fs::rename(&self.live, &self.saved) {
                Ok(()) => return Ok(()),
                Err(e) if matches!(e.raw_os_error(), Some(5 | 32 | 33)) => continue,
                Err(_) => break,
            }
        }
        Err("project_store_return".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tampered_and_linked_dependencies_never_reach_a_grant() {
        let mut random = [0u8; 16];
        getrandom::getrandom(&mut random).unwrap();
        let id = format!("{:032x}", u128::from_le_bytes(random));
        let base = std::env::temp_dir().join(format!("kite-deps-{id}"));
        let work = base.join("job");
        let tree = base.join("node_modules");
        fs::create_dir(&base).unwrap();
        fs::create_dir(&work).unwrap();
        fs::create_dir(&tree).unwrap();
        let mut records = Vec::new();
        for i in 0..128 {
            let name = format!("{i}.js");
            fs::write(tree.join(&name), b"x").unwrap();
            let hex: String = name.bytes().map(|b| format!("{b:02x}")).collect();
            records.push(format!("{hex}:{}\n", sha256_reader(&b"x"[..]).unwrap()));
        }
        records.sort();
        let spec = Lease {
            id,
            digest: sha256_reader(records.concat().as_bytes()).unwrap(),
            hit: true,
            count: 128,
            bytes: 128,
        };
        let acquired = spec.checkout(&work, 1).unwrap();
        assert!(fs::write(work.join("node_modules/1.js"), b"z").is_err());
        acquired.put_back().unwrap();
        fs::write(tree.join("1.js"), b"z").unwrap();
        assert!(spec.checkout(&work, 1).is_err());
        fs::rename(work.join("node_modules"), &tree).unwrap();
        fs::write(tree.join("1.js"), b"x").unwrap();
        fs::hard_link(tree.join("1.js"), base.join("link")).unwrap();
        assert!(spec.checkout(&work, 1).is_err());
        fs::remove_dir_all(base).unwrap();
    }
}
