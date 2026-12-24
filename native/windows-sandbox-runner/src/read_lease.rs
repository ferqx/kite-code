//! Non-inheritable, handle-bound read access. Never follow a path while
//! editing a DACL or restore a stale snapshot over another owner's changes.
use crate::appcontainer_profile::TransientStrictAppContainerProfile;
use std::{fs::File, os::windows::io::AsRawHandle};
use windows::Win32::{
    Foundation::{LocalFree, HANDLE, HLOCAL},
    Security::{
        AclSizeInformation,
        Authorization::{
            BuildTrusteeWithSidW, GetSecurityInfo, SetEntriesInAclW, EXPLICIT_ACCESS_W,
            GRANT_ACCESS, REVOKE_ACCESS, SE_FILE_OBJECT,
        },
        EqualSid, GetAce, GetAclInformation, InitializeSecurityDescriptor, IsValidAcl,
        SetKernelObjectSecurity, SetSecurityDescriptorDacl, ACCESS_ALLOWED_ACE, ACL,
        ACL_SIZE_INFORMATION, DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
        SECURITY_DESCRIPTOR,
    },
};

struct Local(HLOCAL);
impl Drop for Local {
    fn drop(&mut self) {
        unsafe {
            let _ = LocalFree(self.0);
        }
    }
}

const ERROR: &str = "read_lease_invalid";
fn edit(
    file: &File,
    profile: &TransientStrictAppContainerProfile,
    access: Option<u32>,
) -> Result<(), String> {
    let handle = HANDLE(file.as_raw_handle());
    let mut dacl = std::ptr::null_mut();
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    unsafe {
        GetSecurityInfo(
            handle,
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(&mut dacl),
            None,
            Some(&mut descriptor),
        )
        .ok()
        .map_err(|_| ERROR)?;
        let _current = Local(HLOCAL(descriptor.0));
        if dacl.is_null() || !IsValidAcl(dacl).as_bool() {
            return Err(ERROR.into());
        }
        use windows::Win32::Security::{
            GetSecurityDescriptorControl, SetSecurityDescriptorControl,
            PROTECTED_DACL_SECURITY_INFORMATION, SECURITY_DESCRIPTOR_CONTROL,
            SE_DACL_AUTO_INHERITED, SE_DACL_AUTO_INHERIT_REQ, SE_DACL_PROTECTED,
        };
        let mut control = 0;
        let mut revision = 0;
        GetSecurityDescriptorControl(descriptor, &mut control, &mut revision).map_err(|_| ERROR)?;
        let mut entry = EXPLICIT_ACCESS_W::default();
        entry.grfAccessMode = if access.is_some() {
            GRANT_ACCESS
        } else {
            REVOKE_ACCESS
        };
        entry.grfAccessPermissions = access.unwrap_or(0);
        BuildTrusteeWithSidW(&mut entry.Trustee, profile.sid());
        let mut next = std::ptr::null_mut();
        SetEntriesInAclW(Some(&[entry]), Some(dacl), &mut next)
            .ok()
            .map_err(|_| ERROR)?;
        let _next = Local(HLOCAL(next.cast()));
        if next.is_null() || !IsValidAcl(next).as_bool() {
            return Err(ERROR.into());
        }
        let mut absolute = SECURITY_DESCRIPTOR::default();
        let sd = PSECURITY_DESCRIPTOR(std::ptr::addr_of_mut!(absolute).cast());
        InitializeSecurityDescriptor(sd, 1).map_err(|_| ERROR)?;
        SetSecurityDescriptorDacl(sd, true, Some(next), false).map_err(|_| ERROR)?;
        // A newly initialized descriptor otherwise clears the owner's DACL
        // protection flag. Carry the *current* inheritance bits on both edits.
        let mask = SE_DACL_PROTECTED | SE_DACL_AUTO_INHERITED | SE_DACL_AUTO_INHERIT_REQ;
        // The kernel consumes AUTO_INHERIT_REQ when assigning a DACL. Merely
        // copying AUTO_INHERITED loses it on an already converted descriptor.
        let mut requested = control & mask.0;
        if requested & SE_DACL_AUTO_INHERITED.0 != 0 {
            requested |= SE_DACL_AUTO_INHERIT_REQ.0;
        }
        SetSecurityDescriptorControl(sd, mask, SECURITY_DESCRIPTOR_CONTROL(requested))
            .map_err(|_| ERROR)?;
        let mut info = DACL_SECURITY_INFORMATION;
        if control & SE_DACL_PROTECTED.0 != 0 {
            info |= PROTECTED_DACL_SECURITY_INFORMATION;
        }
        SetKernelObjectSecurity(handle, info, sd).map_err(|_| ERROR)?;
        let mut observed = PSECURITY_DESCRIPTOR::default();
        GetSecurityInfo(
            handle,
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            None,
            None,
            Some(&mut observed),
        )
        .ok()
        .map_err(|_| ERROR)?;
        let _observed = Local(HLOCAL(observed.0));
        let mut now = 0;
        GetSecurityDescriptorControl(observed, &mut now, &mut revision).map_err(|_| ERROR)?;
        if (now ^ control) & (SE_DACL_PROTECTED | SE_DACL_AUTO_INHERITED).0 != 0 {
            return Err("read_lease_protection_changed".into());
        }
    }
    Ok(())
}
fn present(file: &File, profile: &TransientStrictAppContainerProfile) -> Result<bool, String> {
    let mut acl: *mut ACL = std::ptr::null_mut();
    let mut sd = PSECURITY_DESCRIPTOR::default();
    unsafe {
        GetSecurityInfo(
            HANDLE(file.as_raw_handle()),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(&mut acl),
            None,
            Some(&mut sd),
        )
        .ok()
        .map_err(|_| ERROR)?;
        let _current = Local(HLOCAL(sd.0));
        if acl.is_null() || !IsValidAcl(acl).as_bool() {
            return Err(ERROR.into());
        }
        let mut info = ACL_SIZE_INFORMATION::default();
        GetAclInformation(
            acl,
            std::ptr::addr_of_mut!(info).cast(),
            std::mem::size_of_val(&info) as u32,
            AclSizeInformation,
        )
        .map_err(|_| ERROR)?;
        for i in 0..info.AceCount {
            let mut ptr = std::ptr::null_mut();
            GetAce(acl, i, &mut ptr).map_err(|_| ERROR)?;
            let header = &*ptr.cast::<windows::Win32::Security::ACE_HEADER>();
            if header.AceType == 0 {
                let ace = ptr.cast::<ACCESS_ALLOWED_ACE>();
                if EqualSid(
                    PSID(std::ptr::addr_of_mut!((*ace).SidStart).cast()),
                    profile.sid(),
                )
                .is_ok()
                {
                    return Ok(true);
                }
            }
        }
    }
    Ok(false)
}

type ObjectId = (u64, [u8; 16]);
#[derive(serde::Deserialize)]
#[serde(untagged)]
enum RecordedObjects {
    Digest(String),
    Legacy(Vec<ObjectId>),
}
fn fingerprint(ids: &mut [ObjectId]) -> Result<String, String> {
    // Fixed-width records keep the root first and the rest order independent.
    if let Some((_, members)) = ids.split_first_mut() {
        members.sort_unstable();
    }
    let mut bytes = Vec::with_capacity(ids.len() * 24);
    for (volume, id) in ids {
        bytes.extend_from_slice(&volume.to_le_bytes());
        bytes.extend_from_slice(id);
    }
    crate::sha256_reader(bytes.as_slice()).map_err(|_| ERROR.to_string())
}

pub struct ReadLease<'a> {
    profile: &'a TransientStrictAppContainerProfile,
    active: Vec<&'a File>,
    journal: Option<std::path::PathBuf>,
}
impl<'a> ReadLease<'a> {
    pub fn create(
        profile: &'a TransientStrictAppContainerProfile,
        files: &'a [(File, bool)],
        name: &str,
        control: &std::path::Path,
        directory: &str,
        traverse_root: bool,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> Result<Self, String> {
        use std::io::{Read, Write};
        use windows::Win32::Storage::FileSystem::{
            FileIdInfo, GetFileInformationByHandleEx, FILE_ID_INFO,
        };
        let _control = crate::resource_handle::checked_file(control, true, 0)?;
        let key = crate::sha256_hex(directory.to_lowercase().as_bytes());
        let journal = control.join(format!("read-{key}.pending"));
        let mut ids = Vec::with_capacity(files.len());
        for (file, _) in files {
            if cancel.load(std::sync::atomic::Ordering::Acquire) {
                return Err("cancelled_before_spawn".into());
            }
            let mut info = FILE_ID_INFO::default();
            unsafe {
                GetFileInformationByHandleEx(
                    HANDLE(file.as_raw_handle()),
                    FileIdInfo,
                    std::ptr::addr_of_mut!(info).cast(),
                    std::mem::size_of_val(&info) as u32,
                )
            }
            .map_err(|_| ERROR)?;
            ids.push((info.VolumeSerialNumber, info.FileId.Identifier));
        }
        let digest = fingerprint(&mut ids)?;
        if journal.try_exists().map_err(|_| ERROR)? {
            let mut bytes = Vec::new();
            crate::resource_handle::checked_file(&journal, false, 256 * 1024)?
                .read_to_end(&mut bytes)
                .map_err(|_| ERROR)?;
            let (prior, expected): (String, RecordedObjects) =
                serde_json::from_slice(&bytes).map_err(|_| ERROR)?;
            let previous = match expected {
                RecordedObjects::Digest(value) => value,
                RecordedObjects::Legacy(mut items) => fingerprint(&mut items)?,
            };
            if digest != previous {
                return Err("read_lease_recovery_identity_changed".into());
            }
            let old = TransientStrictAppContainerProfile::recover_read_lease(&prior)?;
            for (file, _) in files {
                if present(file, &old)? {
                    edit(file, &old, None)?;
                    if present(file, &old)? {
                        return Err("read_lease_cleanup_unknown".into());
                    }
                }
            }
            drop(old);
            std::fs::remove_file(&journal).map_err(|_| ERROR)?;
        }
        let mut pending = crate::private_dir::new_file(&journal)?;
        pending
            .write_all(&serde_json::to_vec(&(name, digest)).map_err(|_| ERROR)?)
            .and_then(|_| pending.sync_all())
            .map_err(|_| ERROR)?;
        drop(pending);
        let mut lease = Self {
            profile,
            active: vec![],
            journal: Some(journal),
        };
        for (index, (file, executable)) in files.iter().enumerate() {
            if cancel.load(std::sync::atomic::Ordering::Acquire) {
                lease.finish()?;
                return Err("cancelled_before_spawn".into());
            }
            if present(file, profile)? {
                return Err(ERROR.into());
            }
            let mask = if traverse_root && index == 0 {
                0x1200a0
            } else {
                0x120089 | if *executable { 0x20 } else { 0 }
            };
            lease.active.push(file);
            edit(file, profile, Some(mask))?;
            if !present(file, profile)? {
                return Err(ERROR.into());
            }
        }
        Ok(lease)
    }
    pub fn finish(&mut self) -> Result<(), String> {
        self.active.retain(|file| {
            edit(file, self.profile, None).is_err() || present(file, self.profile) != Ok(false)
        });
        if self.active.is_empty() {
            if let Some(path) = self.journal.as_ref() {
                std::fs::remove_file(path).map_err(|_| "read_lease_cleanup_unknown")?;
                self.journal = None;
            }
            Ok(())
        } else {
            Err("read_lease_cleanup_unknown".into())
        }
    }
}
impl Drop for ReadLease<'_> {
    fn drop(&mut self) {
        if self.journal.is_some() {
            let _ = self.finish();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        appcontainer_profile::{strict_profile_plan, StrictAppContainerNetwork},
        private_dir,
    };
    use std::os::windows::fs::OpenOptionsExt;
    #[test]
    fn legacy_objects_bind_the_same_root_and_members() {
        let mut ids = vec![(1u64, [0u8; 16]), (1, [1; 16]), (2, [2; 16])];
        let bytes = serde_json::to_vec(&("prior", &ids)).unwrap();
        let (_, RecordedObjects::Legacy(mut old)) =
            serde_json::from_slice::<(String, RecordedObjects)>(&bytes).unwrap()
        else {
            panic!("legacy object list expected")
        };
        let previous = fingerprint(&mut old).unwrap();
        ids.swap(1, 2);
        assert_eq!(fingerprint(&mut ids).unwrap(), previous);
        ids.swap(0, 2);
        assert_ne!(fingerprint(&mut ids).unwrap(), previous);
    }
    #[test]
    fn clears_an_interrupted_lease_before_new_authority() {
        let fresh = || {
            let mut id = [0; 16];
            getrandom::getrandom(&mut id).unwrap();
            let name = format!("kitecode.{:032x}", u128::from_le_bytes(id));
            let plan = strict_profile_plan(&name, StrictAppContainerNetwork::Off).unwrap();
            (
                name,
                TransientStrictAppContainerProfile::create(plan).unwrap(),
            )
        };
        let (name, old) = fresh();
        let root = std::env::temp_dir().join(&name);
        private_dir::create(&root).unwrap();
        let targets = ["sample", "input", "image"].map(|name| root.join(name));
        let mut files = targets.each_ref().map(|target| {
            drop(private_dir::new_file(target).unwrap());
            (
                File::options().access_mode(0x60080).open(target).unwrap(),
                false,
            )
        });
        let active = std::sync::atomic::AtomicBool::new(false);
        let first = ReadLease::create(&old, &files, &name, &root, "same", false, &active).unwrap();
        assert!(present(&files[0].0, &old).unwrap());
        std::mem::forget(first);
        assert!(
            std::fs::metadata(root.join(format!("read-{}.pending", crate::sha256_hex(b"same"))))
                .unwrap()
                .len()
                < 256
        );
        let (name2, new) = fresh();
        assert!(ReadLease::create(&new, &[], &name2, &root, "same", false, &active).is_err());
        assert!(present(&files[0].0, &old).unwrap());
        files.swap(0, 1);
        assert!(ReadLease::create(&new, &files, &name2, &root, "same", false, &active).is_err());
        files.swap(0, 1);
        files.swap(1, 2);
        let mut next =
            ReadLease::create(&new, &files, &name2, &root, "same", false, &active).unwrap();
        for (file, _) in &files {
            assert!(!present(file, &old).unwrap());
        }
        assert!(present(&files[0].0, &new).unwrap());
        next.finish().unwrap();
        assert!(!present(&files[0].0, &new).unwrap());
        drop(next);
        drop(files);
        for target in targets {
            std::fs::remove_file(target).unwrap();
        }
        std::fs::remove_dir(root).unwrap();
    }
}
