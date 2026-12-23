//! A temporary user-session DOS name for a private directory. Some console
//! programs query their volume root. Never grant access to the system drive.
//! The link has no permanent flag or inheritable handle and cannot replace
//! an existing name. All actual access still requires the AppContainer ACL.
use std::{
    fs::File,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use windows::{
    core::{PCSTR, PCWSTR, PWSTR},
    Win32::{
        Foundation::{GetLastError, ERROR_FILE_NOT_FOUND, HANDLE, UNICODE_STRING},
        Security::{
            IsWellKnownSid, WinLocalServiceSid, WinLocalSystemSid, WinNetworkServiceSid, PSID,
        },
        Storage::FileSystem::{
            GetFinalPathNameByHandleW, GetLogicalDrives, QueryDosDeviceW, VOLUME_NAME_NT,
        },
        System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
    },
};

#[repr(C)]
struct Attributes {
    length: u32,
    root: HANDLE,
    name: *mut UNICODE_STRING,
    flags: u32,
    security: *mut std::ffi::c_void,
    qos: *mut std::ffi::c_void,
}
type CreateLink =
    unsafe extern "system" fn(*mut HANDLE, u32, *const Attributes, *const UNICODE_STRING) -> i32;
const UNAVAILABLE: &str = "private_volume_unavailable";
fn counted(data: &mut [u16]) -> Result<UNICODE_STRING, String> {
    let n = u16::try_from(data.len() * 2).map_err(|_| UNAVAILABLE)?;
    Ok(UNICODE_STRING {
        Length: n,
        MaximumLength: n,
        Buffer: PWSTR(data.as_mut_ptr()),
    })
}
pub struct PrivateVolume {
    _owner: OwnedHandle,
    pub root: String,
}
impl PrivateVolume {
    pub fn bind(directory: &File) -> Result<Self, String> {
        let sid = crate::restricted_token::primary_user_sid()?;
        if [WinLocalSystemSid, WinLocalServiceSid, WinNetworkServiceSid]
            .iter()
            .any(|k| unsafe { IsWellKnownSid(PSID(sid.as_ptr().cast_mut().cast()), *k).as_bool() })
        {
            return Err(UNAVAILABLE.into());
        }
        let mut raw = vec![0u16; 32768];
        let length = unsafe {
            GetFinalPathNameByHandleW(HANDLE(directory.as_raw_handle()), &mut raw, VOLUME_NAME_NT)
        } as usize;
        if length == 0
            || length >= raw.len()
            || !String::from_utf16_lossy(&raw[..length]).starts_with(r"\Device\HarddiskVolume")
        {
            return Err(UNAVAILABLE.into());
        }
        let target = counted(&mut raw[..length])?;
        let library: Vec<u16> = "ntdll.dll\0".encode_utf16().collect();
        let module =
            unsafe { GetModuleHandleW(PCWSTR(library.as_ptr())) }.map_err(|_| UNAVAILABLE)?;
        let address =
            unsafe { GetProcAddress(module, PCSTR(c"NtCreateSymbolicLinkObject".as_ptr().cast())) }
                .ok_or(UNAVAILABLE)?;
        let create: CreateLink = unsafe { std::mem::transmute(address) };
        let drives = unsafe { GetLogicalDrives() };
        if drives == 0 {
            return Err(UNAVAILABLE.into());
        }
        for letter in (b'D'..=b'Z').rev() {
            if drives & (1 << (letter - b'A')) != 0 {
                continue;
            }
            let device = [letter as u16, 58, 0];
            let mut buffer = [0u16; 512];
            if unsafe { QueryDosDeviceW(PCWSTR(device.as_ptr()), Some(&mut buffer)) } != 0
                || unsafe { GetLastError() } != ERROR_FILE_NOT_FOUND
            {
                continue;
            }
            let mut name: Vec<u16> = format!(r"\??\{}:", letter as char).encode_utf16().collect();
            let mut name = counted(&mut name)?;
            let attrs = Attributes {
                length: std::mem::size_of::<Attributes>() as u32,
                root: HANDLE::default(),
                name: &mut name,
                flags: 0x40,
                security: std::ptr::null_mut(),
                qos: std::ptr::null_mut(),
            };
            let mut handle = HANDLE::default();
            let status = unsafe { create(&mut handle, 1, &attrs, &target) };
            if status == 0 && !handle.is_invalid() {
                return Ok(Self {
                    _owner: unsafe { OwnedHandle::from_raw_handle(handle.0) },
                    root: format!("{}:\\", letter as char),
                });
            }
            if status != 0xc0000035u32 as i32 {
                return Err(format!("private_volume_status_{:08x}", status as u32));
            }
        }
        Err(UNAVAILABLE.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinct_bindings_disappear_when_the_last_owner_closes() {
        let mut id = [0; 16];
        getrandom::getrandom(&mut id).unwrap();
        let root = std::env::temp_dir().join(format!("kite-{:032x}", u128::from_le_bytes(id)));
        crate::private_dir::create(&root).unwrap();
        let file = crate::resource_handle::checked_file(&root, true, 0).unwrap();
        let a = PrivateVolume::bind(&file).unwrap();
        let b = PrivateVolume::bind(&file).unwrap();
        let first = a.root.clone();
        let second = b.root.clone();
        assert_ne!(first, second);
        assert!(std::path::Path::new(&first).is_dir());
        drop(a);
        assert!(!std::path::Path::new(&first).exists());
        assert!(std::path::Path::new(&second).is_dir());
        drop(b);
        assert!(!std::path::Path::new(&second).exists());
        drop(file);
        std::fs::remove_dir(root).unwrap();
    }
}
