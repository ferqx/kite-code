//! Exercise the production provider through a normal, unmodified console process.
#![cfg(all(windows, feature = "native-test"))]
use kite_process_sandbox::system_image::execute_original;
use kite_windows_runner::{private_dir, resource_handle::checked_file, sha256_hex};
use std::{
    fs,
    io::Write,
    os::windows::{ffi::OsStrExt, io::AsRawHandle},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use windows::{
    core::PCWSTR,
    Win32::{
        Foundation::HANDLE,
        Storage::{
            FileSystem::{FileIdInfo, GetFileInformationByHandleEx, FILE_ID_INFO},
            ProjectedFileSystem::{PrjGetOnDiskFileState, PRJ_FILE_STATE_HYDRATED_PLACEHOLDER},
        },
    },
};

fn put(path: &Path, bytes: &[u8]) {
    private_dir::new_file(path)
        .unwrap()
        .write_all(bytes)
        .unwrap();
}
// Observe a real read, without opening the projected data ourselves. A delay
// after process creation would race both directory enumeration and startup.
fn routed(scratch: &Path) -> bool {
    fs::read_dir(scratch).unwrap().flatten().any(|e| {
        if !e.file_name().to_string_lossy().starts_with("kite-process-") {
            return false;
        }
        let path = e.path().join("live").join("route");
        let name: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
        unsafe { PrjGetOnDiskFileState(PCWSTR(name.as_ptr())) }
            .is_ok_and(|v| v.0 & PRJ_FILE_STATE_HYDRATED_PLACEHOLDER.0 != 0)
    })
}
#[test]
fn projected_private_view_in_appcontainer() {
    let mut entropy = [0; 16];
    getrandom::getrandom(&mut entropy).unwrap();
    let base = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("kite-view-{:x}", u128::from_le_bytes(entropy)));
    let root = base.join("workspace");
    let live = root.join("live");
    let control = base.join("control");
    let temp = base.join("scratch");
    for dir in [&base, &root, &live, &control, &temp] {
        private_dir::create(dir).unwrap();
    }
    // This integration-test executable has just this one test.
    std::env::set_var("TMP", &temp);
    std::env::set_var("TEMP", &temp);
    let image = fs::read(env!("CARGO_BIN_EXE_resource-client")).unwrap();
    let digest = sha256_hex(&image);
    put(&root.join("reader.exe"), &image);
    let route = "nested/运行时 data.txt";
    put(&live.join("route"), route.as_bytes());
    put(&live.join("replaced"), b"prior");
    put(&live.join(".env"), b"private");
    put(&live.join("secret.txt"), b"private");
    put(&live.join("large.bin"), &vec![77u8; 2 * 1024 * 1024 + 13]);
    put(&root.join("unselected"), b"outside");
    fs::hard_link(root.join("unselected"), live.join("link")).unwrap();
    for n in 0..12_100 {
        put(&live.join(format!("item{n:05}")), b"unread");
    }
    let entries = ["", "reader.exe", "live/"].map(|leaf| {
        let f = checked_file(
            &root.join(leaf.trim_end_matches('/')),
            leaf != "reader.exe",
            u64::MAX,
        )
        .unwrap();
        let mut id = FILE_ID_INFO::default();
        unsafe {
            GetFileInformationByHandleEx(
                HANDLE(f.as_raw_handle()),
                FileIdInfo,
                std::ptr::addr_of_mut!(id).cast(),
                std::mem::size_of_val(&id) as u32,
            )
        }
        .unwrap();
        (
            leaf.to_owned(),
            format!(
                "{}:{}",
                id.VolumeSerialNumber,
                u128::from_le_bytes(id.FileId.Identifier)
            ),
        )
    });
    let run = |cancel: &AtomicBool| {
        execute_original(
            &control,
            root.to_str().unwrap(),
            root.to_str().unwrap(),
            "reader.exe",
            &digest,
            &["live/".into()],
            &entries,
            false,
            true,
            &[],
            None,
            cancel,
        )
    };
    let source_acl = || {
        [live.clone(), live.join("route"), live.join("item00010")].map(|file| {
            kite_windows_runner::acl::snapshot_dacl(file.to_str().unwrap())
                .unwrap()
                .descriptor
        })
    };
    let before = source_acl();
    for interrupt in [true, false] {
        let cancel = AtomicBool::new(false);
        let started = Instant::now();
        std::thread::scope(|threads| {
            let guest = threads.spawn(|| run(&cancel));
            while !guest.is_finished() && !routed(&temp) {
                assert!(started.elapsed() < Duration::from_secs(18));
                std::thread::sleep(Duration::from_millis(10));
            }
            let running = !guest.is_finished();
            if interrupt {
                cancel.store(true, Ordering::Release);
            } else if running {
                fs::rename(live.join("replaced"), root.join("parked")).unwrap();
                put(&live.join("replaced"), b"wrong");
                fs::hard_link(root.join("unselected"), live.join("late-link")).unwrap();
                private_dir::create(&live.join("nested")).unwrap();
                put(&live.join(route), b"added");
            }
            let output = guest.join().unwrap();
            if interrupt && running {
                assert_eq!(output.err().as_deref(), Some("process_cancelled"));
                return;
            }
            let done = output.unwrap();
            println!("status={} stdout={} stderr={} elapsed={:?}, mapped={} files / {} bytes, {} leases, {} retained handles",done.code,String::from_utf8_lossy(&done.stdout),String::from_utf8_lossy(&done.stderr),started.elapsed(),done.mapped_files,done.mapped_bytes,done.leased_objects,done.resource_handles);
            assert!(running && !interrupt);
            assert_eq!(done.code, 0);
            assert!(done.projected && done.directory_entries >= 12_100);
            assert_eq!(done.leased_objects, 2);
            assert_eq!(done.resource_handles, 4);
            assert_eq!(done.mapped_files, 3);
            assert_eq!(done.mapped_bytes, route.len() + 5 + 2 * 1024 * 1024 + 13);
        });
        assert_eq!(source_acl(), before);
        for dir in [&control, &temp] {
            assert_eq!(fs::read_dir(dir).unwrap().count(), 0);
        }
    }
    assert_eq!(fs::read(root.join("parked")).unwrap(), b"prior");
    assert_eq!(fs::read(live.join("replaced")).unwrap(), b"wrong");
    assert_eq!(fs::read(live.join(route)).unwrap(), b"added");
    assert!(!live.join("another").exists());
    private_dir::verify(&checked_file(&live, true, 0).unwrap(), true).unwrap();
    assert_eq!(fs::read(live.join("route")).unwrap(), route.as_bytes());
    fs::remove_dir_all(&base).unwrap();
}
