use kite_windows_runner::{
    appcontainer_profile::{strict_profile_plan, StrictAppContainerNetwork},
    network_guard::{NAME, PIPE},
};
use std::{
    fs::File,
    io::Write,
    os::windows::io::{AsRawHandle, FromRawHandle},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use windows::{
    core::{w, GUID, PCWSTR, PWSTR},
    Win32::{
        Foundation::*,
        NetworkManagement::WindowsFilteringPlatform::*,
        Security::{Authorization::*, Isolation::DeriveAppContainerSidFromAppContainerName, *},
        Storage::FileSystem::*,
        System::{Pipes::*, Services::*},
    },
};
static STOP: AtomicBool = AtomicBool::new(false);
struct Engine(HANDLE);
impl Drop for Engine {
    fn drop(&mut self) {
        unsafe {
            let _ = FwpmEngineClose0(self.0);
        }
    }
}
fn ok(code: u32) -> Result<(), ()> {
    if code == 0 {
        Ok(())
    } else {
        Err(())
    }
}
fn restrict(bytes: [u8; 16]) -> Result<Engine, ()> {
    let id = u128::from_le_bytes(bytes);
    let plan = strict_profile_plan(
        &format!("kitecode.{id:032x}"),
        StrictAppContainerNetwork::Off,
    )
    .map_err(|_| ())?;
    let name: Vec<_> = plan.name.encode_utf16().chain([0]).collect();
    let mut h = HANDLE::default();
    let session = FWPM_SESSION0 {
        flags: FWPM_SESSION_FLAG_DYNAMIC,
        ..Default::default()
    };
    unsafe {
        ok(FwpmEngineOpen0(
            PCWSTR::null(),
            10,
            None,
            Some(&session),
            &mut h,
        ))?;
        let owner = Engine(h);
        let mut label: Vec<_> = "Kite isolated process\0".encode_utf16().collect();
        let display = FWPM_DISPLAY_DATA0 {
            name: PWSTR(label.as_mut_ptr()),
            ..Default::default()
        };
        let sub = FWPM_SUBLAYER0 {
            subLayerKey: GUID::from_u128(id),
            displayData: display,
            weight: 0x7000,
            ..Default::default()
        };
        ok(FwpmSubLayerAdd0(h, &sub, PSECURITY_DESCRIPTOR::default()))?;
        let sid =
            DeriveAppContainerSidFromAppContainerName(PCWSTR(name.as_ptr())).map_err(|_| ())?;
        let package = FWPM_FILTER_CONDITION0 {
            fieldKey: FWPM_CONDITION_ALE_PACKAGE_ID,
            matchType: FWP_MATCH_EQUAL,
            conditionValue: FWP_CONDITION_VALUE0 {
                r#type: FWP_SID,
                Anonymous: FWP_CONDITION_VALUE0_0 { sid: sid.0.cast() },
            },
        };
        let external = FWPM_FILTER_CONDITION0 {
            fieldKey: FWPM_CONDITION_FLAGS,
            matchType: FWP_MATCH_FLAGS_NONE_SET,
            conditionValue: FWP_CONDITION_VALUE0 {
                r#type: FWP_UINT32,
                Anonymous: FWP_CONDITION_VALUE0_0 {
                    uint32: FWP_CONDITION_FLAG_IS_LOOPBACK,
                },
            },
        };
        let mut conditions = [package, external];
        let result = [
            FWPM_LAYER_ALE_AUTH_CONNECT_V4,
            FWPM_LAYER_ALE_AUTH_CONNECT_V6,
            FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
            FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6,
        ]
        .into_iter()
        .try_for_each(|layer| {
            let mut f = FWPM_FILTER0 {
                displayData: display,
                layerKey: layer,
                subLayerKey: sub.subLayerKey,
                numFilterConditions: 2,
                filterCondition: conditions.as_mut_ptr(),
                ..Default::default()
            };
            f.action.r#type = FWP_ACTION_BLOCK;
            ok(FwpmFilterAdd0(h, &f, PSECURITY_DESCRIPTOR::default(), None))
        });
        let _ = FreeSid(sid);
        result?;
        Ok(owner)
    }
}
fn handle(file: &File) -> HANDLE {
    HANDLE(file.as_raw_handle())
}
fn listener(first: bool) -> Result<File, ()> {
    unsafe {
        let mut d = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            w!("D:P(A;;GA;;;SY)(A;;GR;;;AU)"),
            SDDL_REVISION_1,
            &mut d,
            None,
        )
        .map_err(|_| ())?;
        let sa = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: d.0,
            ..Default::default()
        };
        let mut flags = PIPE_ACCESS_DUPLEX;
        if first {
            flags |= FILE_FLAG_FIRST_PIPE_INSTANCE
        }
        let pipe = CreateNamedPipeW(
            PIPE,
            flags,
            PIPE_REJECT_REMOTE_CLIENTS | PIPE_NOWAIT,
            33,
            64,
            64,
            0,
            Some(&sa),
        );
        let _ = LocalFree(HLOCAL(d.0));
        if pipe.is_invalid() {
            return Err(());
        }
        Ok(File::from_raw_handle(pipe.0))
    }
}
unsafe extern "system" fn control(code: u32) {
    if code == SERVICE_CONTROL_STOP {
        STOP.store(true, Ordering::Release)
    }
}
unsafe extern "system" fn run(_: u32, _: *mut PWSTR) {
    let Ok(status) = RegisterServiceCtrlHandlerW(NAME, Some(control)) else {
        return;
    };
    let report = |state, code| {
        SetServiceStatus(
            status,
            &SERVICE_STATUS {
                dwServiceType: SERVICE_WIN32_OWN_PROCESS,
                dwCurrentState: state,
                dwControlsAccepted: if state == SERVICE_RUNNING {
                    SERVICE_ACCEPT_STOP
                } else {
                    0
                },
                dwWin32ExitCode: code,
                ..Default::default()
            },
        )
    };
    let serve = || -> Result<(), ()> {
        let mut pending = listener(true)?;
        let mut leases: Vec<(File, Engine)> = Vec::new();
        report(SERVICE_RUNNING, 0).map_err(|_| ())?;
        while !STOP.load(Ordering::Acquire) {
            leases.retain(|(f, _)| PeekNamedPipe(handle(f), None, 0, None, None, None).is_ok());
            match ConnectNamedPipe(handle(&pending), None) {
                Err(e) if e.code() == ERROR_PIPE_LISTENING.to_hresult() => {
                    std::thread::sleep(Duration::from_millis(10));
                    continue;
                }
                Err(e) if e.code() == ERROR_NO_DATA.to_hresult() => {
                    let _ = DisconnectNamedPipe(handle(&pending));
                    continue;
                }
                Err(e) if e.code() != ERROR_PIPE_CONNECTED.to_hresult() => return Err(()),
                _ => {}
            }
            if leases.len() >= 32 {
                let _ = DisconnectNamedPipe(handle(&pending));
                continue;
            }
            let mut file = std::mem::replace(&mut pending, listener(false)?);
            let mut bytes = [0; 16];
            getrandom::getrandom(&mut bytes).map_err(|_| ())?;
            if let Ok(engine) = restrict(bytes) {
                if file.write_all(&bytes).is_ok() {
                    leases.push((file, engine));
                }
            }
        }
        Ok(())
    };
    let _ = report(SERVICE_STOPPED, if serve().is_ok() { 0 } else { 1 });
}
pub fn dispatch() -> bool {
    unsafe {
        StartServiceCtrlDispatcherW(
            [
                SERVICE_TABLE_ENTRYW {
                    lpServiceName: PWSTR(NAME.0.cast_mut()),
                    lpServiceProc: Some(run),
                },
                SERVICE_TABLE_ENTRYW::default(),
            ]
            .as_ptr(),
        )
        .is_ok()
    }
}
