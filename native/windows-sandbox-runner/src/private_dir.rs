//! Private roots are protected at creation. Never widen an existing directory.
use std::{
    fs::File,
    os::windows::{ffi::OsStrExt, io::AsRawHandle},
    path::Path,
    sync::OnceLock,
};
use windows::{
    core::{PCWSTR, PWSTR},
    Win32::{
        Foundation::{LocalFree, HANDLE, HLOCAL},
        Security::{
            Authorization::{
                ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
                GetSecurityInfo, SE_FILE_OBJECT,
            },
            EqualSid, GetAce, GetSecurityDescriptorControl, IsValidAcl, IsValidSid,
            ACCESS_ALLOWED_ACE, ACL, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION,
            PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES,
        },
        Storage::FileSystem::CreateDirectoryW,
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
fn user() -> Result<PSID, String> {
    static SID: OnceLock<Result<Vec<u32>, String>> = OnceLock::new();
    let bytes = SID
        .get_or_init(crate::restricted_token::primary_user_sid)
        .as_ref()
        .map_err(Clone::clone)?;
    Ok(PSID(bytes.as_ptr().cast_mut().cast()))
}
fn with_security<T>(
    path: &Path,
    root: bool,
    create: impl FnOnce(PCWSTR, &SECURITY_ATTRIBUTES) -> Result<T, String>,
) -> Result<T, String> {
    let mut name: Vec<_> = path.as_os_str().encode_wide().collect();
    if !path.is_absolute() || name.contains(&0) {
        return Err("private_path_invalid".into());
    }
    name.push(0);
    // Only the self-relative template is shared. The kernel still constructs
    // each object's inherited DACL from its own parent at creation time.
    thread_local! {
        static ROOT: Result<Local,String> = security_template(true);
        static CHILD: Result<Local,String> = security_template(false);
    }
    let template = if root { &ROOT } else { &CHILD };
    template.with(|descriptor| {
        let sd = descriptor.as_ref().map_err(Clone::clone)?;
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd.0 .0,
            ..Default::default()
        };
        create(PCWSTR(name.as_ptr()), &attributes)
    })
}
fn security_template(root: bool) -> Result<Local, String> {
    let mut text = PWSTR::null();
    unsafe { ConvertSidToStringSidW(user()?, &mut text) }.map_err(|_| "private_sid_string")?;
    let _text = Local(HLOCAL(text.0.cast()));
    let sid = unsafe { text.to_string() }.map_err(|_| "private_sid_string")?;
    let descriptor: Vec<u16> = (if root {
        format!("O:{sid}D:P(A;OICI;FA;;;{sid})\0")
    } else {
        format!("O:{sid}\0")
    })
    .encode_utf16()
    .collect();
    let mut sd = PSECURITY_DESCRIPTOR::default();
    unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            PCWSTR(descriptor.as_ptr()),
            1,
            &mut sd,
            None,
        )
    }
    .map_err(|_| "private_sddl")?;
    if sd.0.is_null() {
        return Err("private_sddl".into());
    }
    Ok(Local(HLOCAL(sd.0)))
}
fn directory(path: &Path, root: bool) -> Result<(), String> {
    with_security(path, root, |name, attributes| {
        unsafe { CreateDirectoryW(name, Some(attributes)) }
            .map_err(|_| "private_create_failed".to_owned())
    })
}
pub fn create(path: &Path) -> Result<(), String> {
    crate::baseline::require_windows_10_22h2_or_later()?;
    directory(path, true)?;
    let result = crate::resource_handle::checked_file(path, true, 0).and_then(|f| verify(&f, true));
    if result.is_err() {
        let _ = std::fs::remove_dir(path);
    }
    result
}
/// Only for descendants of a freshly created private root. An explicit
/// owner is necessary even when the token's default owner is a group.
pub fn directories(root: &Path, path: &Path) -> Result<(), String> {
    let mut here = root.to_owned();
    for part in path
        .strip_prefix(root)
        .map_err(|_| "private_scope")?
        .components()
    {
        let std::path::Component::Normal(leaf) = part else {
            return Err("private_component".into());
        };
        here.push(leaf);
        if !here.try_exists().map_err(|_| "private_directory_unknown")? {
            directory(&here, false)?;
        }
        let _pin = crate::resource_handle::checked_file(&here, true, 0)?;
    }
    Ok(())
}
pub fn new_file(path: &Path) -> Result<File, String> {
    use std::os::windows::io::FromRawHandle;
    use windows::Win32::{
        Foundation::GENERIC_WRITE,
        Storage::FileSystem::{CreateFileW, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_NONE},
    };
    with_security(path, false, |name, attributes| {
        let handle = unsafe {
            CreateFileW(
                name,
                GENERIC_WRITE.0,
                FILE_SHARE_NONE,
                Some(attributes),
                CREATE_NEW,
                FILE_ATTRIBUTE_NORMAL,
                None,
            )
        }
        .map_err(|_| "private_file_create")?;
        let file = unsafe { File::from_raw_handle(handle.0) };
        verify(&file, false)?;
        Ok(file)
    })
}
pub fn verify(file: &File, private_root: bool) -> Result<(), String> {
    let mut owner = PSID::default();
    let mut acl: *mut ACL = std::ptr::null_mut();
    let mut sd = PSECURITY_DESCRIPTOR::default();
    let info = if private_root {
        OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION
    } else {
        OWNER_SECURITY_INFORMATION
    };
    unsafe {
        GetSecurityInfo(
            HANDLE(file.as_raw_handle()),
            SE_FILE_OBJECT,
            info,
            Some(&mut owner),
            None,
            if private_root { Some(&mut acl) } else { None },
            None,
            Some(&mut sd),
        )
    }
    .ok()
    .map_err(|_| "private_owner_query")?;
    let _sd = Local(HLOCAL(sd.0));
    if owner.0.is_null()
        || !unsafe { IsValidSid(owner).as_bool() }
        || unsafe { EqualSid(owner, user()?) }.is_err()
    {
        return Err("private_owner_invalid".into());
    }
    if private_root {
        let mut control = 0;
        let mut revision = 0;
        unsafe { GetSecurityDescriptorControl(sd, &mut control, &mut revision) }
            .map_err(|_| "private_control")?;
        if control & 0x1000 == 0
            || acl.is_null()
            || !unsafe { IsValidAcl(acl).as_bool() }
            || unsafe { (*acl).AceCount } != 1
        {
            return Err("private_acl_invalid".into());
        }
        let mut raw = std::ptr::null_mut();
        unsafe { GetAce(acl, 0, &mut raw) }.map_err(|_| "private_ace")?;
        let ace = unsafe { &*raw.cast::<ACCESS_ALLOWED_ACE>() };
        if ace.Header.AceType != 0 || ace.Header.AceFlags != 3 || ace.Mask != 0x1f01ff {
            return Err("private_ace_invalid".into());
        }
        let granted = PSID(std::ptr::addr_of!(ace.SidStart).cast_mut().cast());
        unsafe { EqualSid(granted, user()?) }.map_err(|_| "private_sid_invalid")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explicit_owner_and_protected_dacl_before_any_grant() {
        let mut id = [0u8; 16];
        getrandom::getrandom(&mut id).unwrap();
        let root = std::env::temp_dir().join(format!("kite-acl-{:032x}", u128::from_le_bytes(id)));
        create(&root).unwrap();
        assert!(create(&root).is_err());
        let child = root.join("child");
        directories(&root, &child).unwrap();
        new_file(&child.join("payload")).unwrap();
        let pin = crate::resource_handle::checked_file(&child, true, 0).unwrap();
        assert!(verify(&pin, true).is_err());
        drop(pin);
        std::fs::remove_dir_all(root).unwrap();
    }
}
