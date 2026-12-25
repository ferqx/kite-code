use windows::Win32::System::SystemInformation::OSVERSIONINFOW;
const WINDOWS_10_22H2_BUILD: u32 = 19_045;

#[link(name = "ntdll")]
extern "system" {
    fn RtlGetVersion(version: *mut OSVERSIONINFOW) -> i32;
}

/// RtlGetVersion is used instead of the manifest-sensitive GetVersionEx API,
/// so Windows 10 and Windows 11 report their actual build to the fail-closed
/// compatibility check.
pub fn require_windows_10_22h2_or_later() -> Result<(), String> {
    let mut version = OSVERSIONINFOW {
        dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
        ..Default::default()
    };
    let status = unsafe { RtlGetVersion(&mut version) };
    if status < 0 {
        return Err("windows_version_query_failed".to_string());
    }
    if !version_meets_windows_10_22h2_floor(version.dwMajorVersion, version.dwBuildNumber) {
        return Err(format!(
            "unsupported_windows_version: requires Windows 10 22H2 (10.0.{WINDOWS_10_22H2_BUILD}) or later, got {}.{}.{}",
            version.dwMajorVersion, version.dwMinorVersion, version.dwBuildNumber
        ));
    }
    Ok(())
}

fn version_meets_windows_10_22h2_floor(major: u32, build: u32) -> bool {
    major >= 10 && build >= WINDOWS_10_22H2_BUILD
}

#[test]
fn windows_10_api_floor_accepts_22h2_and_windows_11_builds() {
    assert!(version_meets_windows_10_22h2_floor(10, 19_045));
    assert!(version_meets_windows_10_22h2_floor(10, 26_200));
    assert!(!version_meets_windows_10_22h2_floor(10, 19_044));
    assert!(!version_meets_windows_10_22h2_floor(6, 9_999));
}
