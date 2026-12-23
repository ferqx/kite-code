//! Exclusive checkout of a host-created private dependency directory. Never
//! accept an absolute path, a link or a reusable AppContainer identity.
use kite_windows_runner::resource_handle::checked_file;
use kite_windows_runner::sha256_reader;
use std::{
    fs::{self, File},
    path::{Path, PathBuf},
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
fn private_base(path: &Path) -> Result<File, String> {
    let file = pin(path, true)?;
    kite_windows_runner::private_dir::verify(&file, true)?;
    Ok(file)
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

// Only the trusted adapter selects the mount leaf. It never comes from the wire.
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.ends_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}
impl Image {
    pub fn checkout(&self, bin: &Path, name: &'static str) -> Result<Checkout, String> {
        if !valid_name(name)
            || self.id.len() != 32
            || !self.id.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(INVALID.into());
        }
        let base = std::env::temp_dir().join(format!("kite-runtime-{}", self.id));
        let mut entry = Checkout {
            _base: private_base(&base)?,
            saved: base.join(name),
            live: bin.join(name),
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
    pub fn checkout(
        &self,
        work: &Path,
        name: &'static str,
        modules: usize,
    ) -> Result<Checkout, String> {
        if !valid_name(name)
            || self.id.len() != 32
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
            _base: private_base(&base)?,
            saved: base.join(name),
            live: work.join(name),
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
        let name = "shared-data";
        let tree = base.join(name);
        kite_windows_runner::private_dir::create(&base).unwrap();
        fs::create_dir(&work).unwrap();
        kite_windows_runner::private_dir::directories(&base, &tree).unwrap();
        let mut records = Vec::new();
        for i in 0..128 {
            let name = format!("{i}.js");
            std::io::Write::write_all(
                &mut kite_windows_runner::private_dir::new_file(&tree.join(&name)).unwrap(),
                b"x",
            )
            .unwrap();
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
        let acquired = spec.checkout(&work, name, 1).unwrap();
        assert!(fs::write(work.join(name).join("1.js"), b"z").is_err());
        acquired.put_back().unwrap();
        fs::write(tree.join("1.js"), b"z").unwrap();
        assert!(spec.checkout(&work, name, 1).is_err());
        fs::rename(work.join(name), &tree).unwrap();
        fs::write(tree.join("1.js"), b"x").unwrap();
        fs::hard_link(tree.join("1.js"), base.join("link")).unwrap();
        assert!(spec.checkout(&work, name, 1).is_err());
        fs::remove_dir_all(base).unwrap();
    }
}
