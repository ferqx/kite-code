//! MSYS places the two shared object directories under global/session parents.
//! In the offline sandbox only the package's own namespace is available.
//! Keep the original descriptor, access mask and leaf within that namespace.
use super::{GetLastError, GetModuleHandleA, GetProcAddress, Handle, SetLastError};
use std::{ffi::c_void, mem, ptr, slice};

#[link(name = "kernel32")]
extern "system" {
    fn GetAppContainerNamedObjectPath(
        token: Handle,
        sid: Handle,
        capacity: u32,
        object_path: *mut u16,
        length: *mut u32,
    ) -> i32;
}

#[repr(C)]
struct Name {
    len: u16,
    maximum: u16,
    value: *const u16,
}
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Attributes {
    size: u32,
    parent: Handle,
    name: *const Name,
    flags: u32,
    descriptor: *mut c_void,
    quality: *mut c_void,
}
type CreateDirectory = unsafe extern "system" fn(*mut Handle, u32, *const Attributes) -> i32;

fn msys_leaf(input: &[u16]) -> Option<&[u16]> {
    let last = input.iter().rposition(|&c| c == 92)?;
    let (prefix, leaf) = input.split_at(last);
    if !leaf.iter().copied().take(6).eq(r"\msys-".encode_utf16()) {
        return None;
    }
    let session = r"\Sessions\BNOLINKS\";
    let valid = prefix
        .iter()
        .copied()
        .eq(r"\BaseNamedObjects".encode_utf16())
        || (prefix.len() > session.len()
            && prefix
                .iter()
                .copied()
                .take(session.len())
                .eq(session.encode_utf16())
            && prefix[session.len()..]
                .iter()
                .all(|c| (48..=57).contains(c)));
    valid.then_some(leaf)
}

#[no_mangle]
pub unsafe extern "system" fn NtCreateDirectoryObject(
    handle: *mut Handle,
    access: u32,
    attributes: *const Attributes,
) -> i32 {
    let address = GetProcAddress(
        GetModuleHandleA(b"ntdll.dll\0".as_ptr()),
        b"NtCreateDirectoryObject\0".as_ptr(),
    );
    if address.is_null() {
        return 0xc000007au32 as i32;
    }
    let create: CreateDirectory = mem::transmute(address);
    let Some(attr) = attributes.as_ref() else {
        return create(handle, access, attributes);
    };
    let Some(name) = attr.name.as_ref() else {
        return create(handle, access, attributes);
    };
    if !attr.parent.is_null()
        || name.value.is_null()
        || name.len > name.maximum
        || name.len % 2 != 0
    {
        return create(handle, access, attributes);
    }
    let Some(leaf) = msys_leaf(slice::from_raw_parts(name.value, usize::from(name.len) / 2)) else {
        return create(handle, access, attributes);
    };
    let mut buffer = [0u16; 512];
    let mut size = 0;
    let error = GetLastError();
    let ok = GetAppContainerNamedObjectPath(
        ptr::null_mut(),
        ptr::null_mut(),
        buffer.len() as u32,
        buffer.as_mut_ptr(),
        &mut size,
    );
    SetLastError(error);
    // A normal or restricted desktop token does not have a package namespace.
    if ok == 0 || buffer[0] == 0 {
        return create(handle, access, attributes);
    }
    let end = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    let end = if buffer.get(end.wrapping_sub(1)) == Some(&92) {
        end - 1
    } else {
        end
    };
    if end + leaf.len() >= buffer.len() {
        return 0xc0000106u32 as i32;
    }
    buffer[end..end + leaf.len()].copy_from_slice(leaf);
    let len = ((end + leaf.len()) * 2) as u16;
    let scoped = Name {
        len,
        maximum: len + 2,
        value: buffer.as_ptr(),
    };
    let mapped = Attributes {
        name: &scoped,
        ..*attr
    };
    create(handle, access, &mapped)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_msys_parent_directories() {
        for path in [
            r"\BaseNamedObjects\msys-2.0S5-abc",
            r"\Sessions\BNOLINKS\1\msys-2.0S5-abc",
        ] {
            assert!(msys_leaf(&path.encode_utf16().collect::<Vec<_>>()).is_some());
        }
        for path in [
            r"\BaseNamedObjects\other",
            r"\Sessions\BNOLINKS\2\foo\msys-2",
            r"\BaseNamedObjects\msys-2\other",
        ] {
            assert!(msys_leaf(&path.encode_utf16().collect::<Vec<_>>()).is_none());
        }
    }
}
