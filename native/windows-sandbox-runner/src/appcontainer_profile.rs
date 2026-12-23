//! Lifecycle ownership for the strict Windows AppContainer candidate.
//!
//! A profile is an AppContainer security identity, never a Windows login
//! account. The strict backend creates one random profile for one invocation,
//! waits for its Job to be empty elsewhere, and then lets this owner delete
//! the profile. The runner binds security capabilities before resume.

use std::ffi::c_void;
use std::ptr;

use windows::core::PCWSTR;
use windows::Win32::Security::Isolation::{CreateAppContainerProfile, DeleteAppContainerProfile};
use windows::Win32::Security::{
    CreateWellKnownSid, FreeSid, IsValidSid, WinCapabilityInternetClientSid, PSID,
    SECURITY_MAX_SID_SIZE, SID_AND_ATTRIBUTES,
};

use crate::acl;
use crate::job::{GENERIC_EXECUTE, GENERIC_READ, RUNTIME_ALLOW, WORKSPACE_ALLOW};

/// AppContainer process creation needs the system and profile variables.
/// Never forward the caller's profile, search path or credentials.
pub fn offline_environment(
    private_dir: &str,
) -> Result<std::collections::BTreeMap<String, String>, String> {
    let system = std::env::var("SystemRoot").map_err(|_| "isolated_system_missing")?;
    let temp = private_dir.to_string();
    Ok([
        (
            "SystemDrive".into(),
            std::env::var("SystemDrive").map_err(|_| "isolated_drive_missing")?,
        ),
        ("SystemRoot".into(), system.clone()),
        ("windir".into(), system.clone()),
        ("PATH".into(), format!(r"{system}\System32")),
        ("APPDATA".into(), temp.clone()),
        ("LOCALAPPDATA".into(), temp.clone()),
        ("USERPROFILE".into(), temp.clone()),
        ("TMP".into(), temp.clone()),
        ("TEMP".into(), temp),
    ]
    .into_iter()
    .collect())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StrictAppContainerNetwork {
    Off,
    AllowAll,
}

/// The immutable identity plan is data-only so TypeScript transport decoding
/// can later bind it to the same invocation name before any native launch.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StrictAppContainerProfilePlan {
    pub name: String,
    pub network: StrictAppContainerNetwork,
}

pub fn strict_profile_plan(
    invocation_name: &str,
    network: StrictAppContainerNetwork,
) -> Result<StrictAppContainerProfilePlan, String> {
    if !valid_invocation_name(invocation_name) {
        return Err("strict_appcontainer_invocation_name_invalid".to_string());
    }
    let network_suffix = match network {
        StrictAppContainerNetwork::Off => "offline",
        StrictAppContainerNetwork::AllowAll => "online",
    };
    let invocation_suffix = invocation_name
        .strip_prefix("kitecode.")
        .expect("validated invocation name has prefix");
    Ok(StrictAppContainerProfilePlan {
        // AppContainer profile names have a short platform limit. The full
        // invocation identity remains in the framed request; this native
        // name only carries its unique 128-bit suffix and profile class.
        name: format!("KiteStrict-{network_suffix}-{invocation_suffix}"),
        network,
    })
}

/// Owns an AppContainer profile and its allocated SID. Dropping this value
/// deletes only the random invocation profile; cleanup callers must retain it
/// until the process Job, filesystem ACEs, and named handles are already gone.
pub struct TransientStrictAppContainerProfile {
    plan: StrictAppContainerProfilePlan,
    sid: PSID,
    user_owned_output: bool,
}

impl TransientStrictAppContainerProfile {
    pub fn create(plan: StrictAppContainerProfilePlan) -> Result<Self, String> {
        let name = wide(&plan.name);
        let display_name = wide("Kite Code strict shell invocation");
        let description = wide("Transient Kite Code AppContainer profile");
        let internet_capability = match plan.network {
            StrictAppContainerNetwork::Off => None,
            StrictAppContainerNetwork::AllowAll => Some(WellKnownSid::internet_client()?),
        };
        let capabilities = internet_capability.as_ref().map(|capability| {
            vec![SID_AND_ATTRIBUTES {
                Sid: capability.sid,
                Attributes: 0,
            }]
        });
        let sid = unsafe {
            CreateAppContainerProfile(
                PCWSTR(name.as_ptr()),
                PCWSTR(display_name.as_ptr()),
                PCWSTR(description.as_ptr()),
                capabilities.as_deref(),
            )
        }
        .map_err(|error| format!("strict_appcontainer_profile_create_failed: {error}"))?;
        if sid.0.is_null() || unsafe { !IsValidSid(sid).as_bool() } {
            if !sid.0.is_null() {
                unsafe {
                    let _ = FreeSid(sid);
                }
            }
            return Err("strict_appcontainer_profile_create_failed: invalid SID".to_string());
        }
        Ok(Self {
            plan,
            sid,
            user_owned_output: false,
        })
    }

    pub fn name(&self) -> &str {
        &self.plan.name
    }

    pub(crate) fn recover_read_lease(name: &str) -> Result<Self, String> {
        use windows::Win32::Security::Isolation::DeriveAppContainerSidFromAppContainerName;
        let plan = strict_profile_plan(name, StrictAppContainerNetwork::Off)?;
        let sid =
            unsafe { DeriveAppContainerSidFromAppContainerName(PCWSTR(wide(&plan.name).as_ptr())) }
                .map_err(|_| "read_lease_identity_unknown")?;
        Ok(Self {
            plan,
            sid,
            user_owned_output: false,
        })
    }
    pub fn require_user_owned_output(&mut self) {
        self.user_owned_output = true;
    }
    pub fn sid(&self) -> PSID {
        self.sid
    }

    pub fn verify_offline_child(
        &self,
        process: windows::Win32::Foundation::HANDLE,
    ) -> Result<(), String> {
        if self.network() != StrictAppContainerNetwork::Off {
            return Err("strict_profile_not_offline".into());
        }
        if self.user_owned_output {
            crate::restricted_token::require_output_owner(process)?;
        }
        crate::restricted_token::verify_offline_container(process, self.sid)
            .map_err(|_| "strict_profile_token_mismatch".to_owned())
    }

    pub fn network(&self) -> StrictAppContainerNetwork {
        self.plan.network
    }
}

impl TransientStrictAppContainerProfile {
    pub fn finish(mut self) -> Result<(), String> {
        let name = wide(&self.plan.name);
        unsafe { DeleteAppContainerProfile(PCWSTR(name.as_ptr())) }
            .map_err(|error| format!("strict_appcontainer_profile_cleanup_failed: {error}"))?;
        self.release_sid();
        Ok(())
    }

    fn release_sid(&mut self) {
        unsafe {
            let _ = FreeSid(self.sid);
        }
        self.sid = PSID(ptr::null_mut());
    }
}
impl Drop for TransientStrictAppContainerProfile {
    fn drop(&mut self) {
        if !self.sid.0.is_null() {
            let name = wide(&self.plan.name);
            unsafe {
                let _ = DeleteAppContainerProfile(PCWSTR(name.as_ptr()));
            }
            self.release_sid();
        }
    }
}

/// Invocation-scoped direct-Workspace ACL grants for the strict profile.
/// The profile is never retained beyond this lease. Callers must drop the
/// lease only after the AppContainer Job has confirmed zero active processes.
pub struct StrictAppContainerAclLease<'a> {
    profile: &'a TransientStrictAppContainerProfile,
    granted: Vec<String>,
}

impl<'a> StrictAppContainerAclLease<'a> {
    pub fn acquire(
        profile: &'a TransientStrictAppContainerProfile,
        workspace_root: &str,
        runtime_root: &str,
        shell_runtime_root: &str,
    ) -> Result<Self, String> {
        Self::grant(
            profile,
            [
                (workspace_root, WORKSPACE_ALLOW),
                (runtime_root, RUNTIME_ALLOW),
                (shell_runtime_root, GENERIC_READ | GENERIC_EXECUTE),
            ],
        )
    }

    /// Data-only hosts transfer inputs and results via pipes. Never grant
    /// deletion, ACL modification or writes on any host directory.
    pub fn readonly(
        profile: &'a TransientStrictAppContainerProfile,
        roots: [&str; 3],
    ) -> Result<Self, String> {
        Self::grant(profile, roots.map(|p| (p, GENERIC_READ | GENERIC_EXECUTE)))
    }

    /// Never propagate a package SID onto a system binary or its parent.
    /// Pinned inputs deny writing or deletion. New files inherit access only
    /// inside the job's private directory. The host selects publication separately.
    pub fn private_operands(
        profile: &'a TransientStrictAppContainerProfile,
        cwd: &str,
        create: bool,
    ) -> Result<Self, String> {
        if !create {
            return Self::grant(profile, [(cwd, GENERIC_READ)]);
        }
        let lease = Self {
            profile,
            granted: vec![cwd.into()],
        };
        crate::acl::grant_private_output(cwd, profile.sid()).map_err(|_| "output_access_failed")?;
        Ok(lease)
    }

    /// A prepared image is executable. Data and disposable output directories
    /// receive no execute, delete-root or DACL modification privilege.
    pub fn resources(
        profile: &'a TransientStrictAppContainerProfile,
        image: &str,
        data: &str,
        cwd: &str,
        writable: bool,
    ) -> Result<Self, String> {
        if data == cwd {
            if writable {
                return Err("resource_view_read_only".into());
            }
            return Self::grant(
                profile,
                [
                    (image, GENERIC_READ | GENERIC_EXECUTE),
                    (data, GENERIC_READ),
                ],
            );
        }
        let work = if writable {
            GENERIC_READ | crate::job::GENERIC_WRITE | 0x40
        } else {
            GENERIC_READ
        };
        Self::grant(
            profile,
            [
                (image, GENERIC_READ | GENERIC_EXECUTE),
                (data, GENERIC_READ),
                (cwd, work),
            ],
        )
    }

    // Only a fresh, empty cache created inside this invocation can be added.
    // FILE_DELETE_CHILD permits webpack to rotate cache entries, not the root.
    pub fn add_build_cache(&mut self, path: &str) -> Result<(), String> {
        acl::grant_access(
            path,
            self.profile.sid(),
            GENERIC_READ | GENERIC_EXECUTE | crate::job::GENERIC_WRITE | 0x40,
        )
        .map_err(|_| "cache_grant_failed".to_owned())?;
        self.granted.push(path.to_owned());
        Ok(())
    }

    fn grant<const N: usize>(
        profile: &'a TransientStrictAppContainerProfile,
        roots: [(&str, u32); N],
    ) -> Result<Self, String> {
        let mut lease = Self {
            profile,
            granted: Vec::new(),
        };
        for (path, access) in roots {
            if let Err(error) = acl::grant_access(path, lease.profile.sid(), access) {
                let cleanup = lease.finish();
                return Err(match cleanup {
                    Ok(()) => format!("strict_appcontainer_acl_grant_failed: {error}"),
                    Err(cleanup_error) => format!(
                        "strict_appcontainer_acl_grant_failed: {error}; cleanup failed: {cleanup_error}"
                    ),
                });
            }
            lease.granted.push(path.to_string());
        }
        Ok(lease)
    }

    pub fn finish(&mut self) -> Result<(), String> {
        let mut failures = Vec::new();
        for path in self.granted.drain(..).rev() {
            if let Err(error) = acl::revoke_access(&path, self.profile.sid()) {
                failures.push(error.to_string());
            }
        }
        if failures.is_empty() {
            Ok(())
        } else {
            Err(format!(
                "strict_appcontainer_acl_cleanup_failed: {}",
                failures.join("; ")
            ))
        }
    }
}

impl Drop for StrictAppContainerAclLease<'_> {
    fn drop(&mut self) {
        let _ = self.finish();
    }
}

struct WellKnownSid {
    _storage: Vec<usize>,
    sid: PSID,
}

impl WellKnownSid {
    fn internet_client() -> Result<Self, String> {
        let bytes = SECURITY_MAX_SID_SIZE as usize;
        let mut storage = vec![0usize; bytes.div_ceil(std::mem::size_of::<usize>())];
        let sid = PSID(storage.as_mut_ptr().cast::<c_void>());
        let mut written = bytes as u32;
        unsafe {
            CreateWellKnownSid(
                WinCapabilityInternetClientSid,
                PSID(ptr::null_mut()),
                sid,
                &mut written,
            )
        }
        .map_err(|error| format!("strict_appcontainer_capability_sid_failed: {error}"))?;
        if written == 0 || written as usize > bytes || unsafe { !IsValidSid(sid).as_bool() } {
            return Err("strict_appcontainer_capability_sid_failed: invalid SID".to_string());
        }
        Ok(Self {
            _storage: storage,
            sid,
        })
    }
}

fn valid_invocation_name(value: &str) -> bool {
    let suffix = value.strip_prefix("kitecode.").unwrap_or("");
    suffix.len() == 32 && suffix.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::c_void;
    use std::fs::{create_dir_all, remove_dir_all};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, GetLastError, HANDLE};
    use windows::Win32::Security::SECURITY_CAPABILITIES;
    use windows::Win32::System::JobObjects::AssignProcessToJobObject;
    use windows::Win32::System::Threading::{
        CreateProcessW, DeleteProcThreadAttributeList, InitializeProcThreadAttributeList,
        ResumeThread, UpdateProcThreadAttribute, WaitForSingleObject, CREATE_SUSPENDED,
        CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT, LPPROC_THREAD_ATTRIBUTE_LIST,
        PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, STARTUPINFOEXW,
    };

    #[test]
    fn plans_distinct_offline_and_approved_network_profiles() {
        let invocation = "kitecode.0123456789abcdef0123456789abcdef";
        let offline = strict_profile_plan(invocation, StrictAppContainerNetwork::Off).unwrap();
        let online = strict_profile_plan(invocation, StrictAppContainerNetwork::AllowAll).unwrap();
        assert_ne!(offline.name, online.name);
        assert_ne!(offline.network, online.network);
    }

    #[test]
    fn rejects_unbound_or_noncanonical_profile_names() {
        assert!(strict_profile_plan("kitecode.short", StrictAppContainerNetwork::Off).is_err());
        assert!(strict_profile_plan(
            "other.0123456789abcdef0123456789abcdef",
            StrictAppContainerNetwork::Off
        )
        .is_err());
    }

    #[test]
    fn creates_and_deletes_an_offline_appcontainer_profile_without_a_login_account() {
        let invocation = format!("kitecode.{:032x}", unique_test_suffix());
        let plan = strict_profile_plan(&invocation, StrictAppContainerNetwork::Off).unwrap();
        let name = plan.name.clone();
        let profile = TransientStrictAppContainerProfile::create(plan).unwrap();
        assert_eq!(profile.name(), name);
        assert_eq!(profile.network(), StrictAppContainerNetwork::Off);
        assert!(!profile.sid().0.is_null());
        profile.finish().unwrap();
    }

    #[test]
    fn lease_grants_and_revokes_only_invocation_directories() {
        let invocation = format!("kitecode.{:032x}", unique_test_suffix());
        let profile = TransientStrictAppContainerProfile::create(
            strict_profile_plan(&invocation, StrictAppContainerNetwork::Off).unwrap(),
        )
        .unwrap();
        let root = std::env::temp_dir().join(format!("kite-strict-acl-{}", unique_test_suffix()));
        let workspace = root.join("workspace");
        let runtime = root.join("runtime");
        let shell = root.join("shell");
        create_dir_all(&workspace).unwrap();
        create_dir_all(&runtime).unwrap();
        create_dir_all(&shell).unwrap();
        let mut lease = StrictAppContainerAclLease::acquire(
            &profile,
            &path_string(&workspace),
            &path_string(&runtime),
            &path_string(&shell),
        )
        .unwrap();
        for path in [&workspace, &runtime, &shell] {
            assert!(acl::has_ace_for_sid(
                &path_string(path),
                profile.sid(),
                acl::ACCESS_ALLOWED_ACE_TYPE
            )
            .unwrap());
        }
        lease.finish().unwrap();
        drop(lease);
        for path in [&workspace, &runtime, &shell] {
            assert!(!acl::has_ace_for_sid(
                &path_string(path),
                profile.sid(),
                acl::ACCESS_ALLOWED_ACE_TYPE
            )
            .unwrap());
        }
        profile.finish().unwrap();
        remove_dir_all(root).unwrap();
    }

    #[test]
    fn starts_a_process_with_the_offline_appcontainer_security_capability() {
        let invocation = format!("kitecode.{:032x}", unique_test_suffix());
        let plan = strict_profile_plan(&invocation, StrictAppContainerNetwork::Off).unwrap();
        let profile = TransientStrictAppContainerProfile::create(plan).unwrap();
        let system_root = std::env::var("SystemRoot").expect("SystemRoot is available on Windows");
        let root = std::env::temp_dir().join(format!("kite-offline-{invocation}"));
        std::fs::create_dir(&root).unwrap();
        let workspace = root.join("workspace");
        let shell = root.join("shell");
        let runtime = root.join("runtime");
        for path in [&workspace, &shell, &runtime] {
            std::fs::create_dir(path).unwrap();
        }
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        // Establish positive controls outside the sandbox before testing denial.
        let control = std::net::TcpStream::connect(address).unwrap();
        drop(listener.accept().unwrap());
        drop(control);
        listener.set_nonblocking(true).unwrap();
        std::fs::write(root.join("outside.txt"), "outside").unwrap();
        let mut lease = StrictAppContainerAclLease::acquire(
            &profile,
            &path_string(&workspace),
            &path_string(&runtime),
            &path_string(&shell),
        )
        .unwrap();
        let binary = shell.join("probe.exe");
        std::fs::copy(std::env::current_exe().unwrap(), &binary).unwrap();
        std::fs::write(workspace.join("endpoint"), address.to_string()).unwrap();
        let executable = wide(&path_string(&binary));
        let cwd = wide(&path_string(&workspace));
        let temp = path_string(&runtime);
        let environment = wide(&format!(
            "APPDATA={temp}\0KITE_STRICT_PROBE={invocation}\0LOCALAPPDATA={temp}\0PATH={system_root}\\System32\0SystemDrive={}\0SystemRoot={system_root}\0TEMP={temp}\0TMP={temp}\0USERPROFILE={temp}\0windir={system_root}\0",
            std::env::var("SystemDrive").unwrap()
        ));
        let command = format!(
            r#""{}" --ignored --exact appcontainer_profile::tests::offline_child_probe --test-threads=1"#,
            binary.display()
        );
        let mut command_w = wide(&command);
        let mut bytes = 0usize;
        unsafe {
            let _ = InitializeProcThreadAttributeList(
                LPPROC_THREAD_ATTRIBUTE_LIST(ptr::null_mut()),
                1,
                0,
                &mut bytes,
            );
        }
        assert!(bytes > 0, "attribute-list size query failed: {}", unsafe {
            GetLastError().0
        });
        let mut storage = vec![0usize; bytes.div_ceil(std::mem::size_of::<usize>())];
        let attributes = LPPROC_THREAD_ATTRIBUTE_LIST(storage.as_mut_ptr().cast::<c_void>());
        unsafe { InitializeProcThreadAttributeList(attributes, 1, 0, &mut bytes) }
            .expect("initialize attribute list");
        let mut capabilities = SECURITY_CAPABILITIES {
            AppContainerSid: profile.sid(),
            Capabilities: ptr::null_mut(),
            CapabilityCount: 0,
            Reserved: 0,
        };
        unsafe {
            UpdateProcThreadAttribute(
                attributes,
                0,
                PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES as usize,
                Some((&mut capabilities as *mut SECURITY_CAPABILITIES).cast::<c_void>()),
                std::mem::size_of::<SECURITY_CAPABILITIES>(),
                None,
                None,
            )
        }
        .expect("set AppContainer security capability");
        let startup = STARTUPINFOEXW {
            StartupInfo: Default::default(),
            lpAttributeList: attributes,
        };
        let mut startup = startup;
        startup.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
        let mut process = PROCESS_INFORMATION::default();
        let created = unsafe {
            CreateProcessW(
                PCWSTR(executable.as_ptr()),
                PWSTR(command_w.as_mut_ptr()),
                None,
                None,
                false,
                CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
                Some(environment.as_ptr().cast()),
                PCWSTR(cwd.as_ptr()),
                &startup.StartupInfo,
                &mut process,
            )
        };
        unsafe {
            DeleteProcThreadAttributeList(attributes);
        }
        created.expect("create offline AppContainer process");
        assert_ne!(process.hProcess, HANDLE::default());
        assert_ne!(process.hThread, HANDLE::default());
        let job = crate::job::create_job(2).expect("create strict AppContainer Job");
        unsafe { AssignProcessToJobObject(job, process.hProcess) }
            .expect("assign AppContainer child to Job before resume");
        if let Err(reason) = profile.verify_offline_child(process.hProcess) {
            let _ = crate::job::terminate_job_and_confirm(job, 5000);
            unsafe {
                let _ = CloseHandle(process.hThread);
                let _ = CloseHandle(process.hProcess);
                let _ = CloseHandle(job);
            }
            panic!("{reason}");
        }
        assert_ne!(unsafe { ResumeThread(process.hThread) }, u32::MAX);
        let wait = unsafe { WaitForSingleObject(process.hProcess, 15000) }.0;
        let exit = crate::job::child_exit_code(process.hProcess);
        let stopped = crate::job::terminate_job_and_confirm(job, 5000);
        unsafe {
            let _ = CloseHandle(process.hThread);
            let _ = CloseHandle(process.hProcess);
            let _ = CloseHandle(job);
        }
        assert!(stopped.confirmed());
        for path in [&workspace, &runtime, &shell] {
            assert!(acl::has_ace_for_sid(
                &path_string(path),
                profile.sid(),
                acl::ACCESS_ALLOWED_ACE_TYPE
            )
            .unwrap());
        }
        lease.finish().unwrap();
        drop(lease);
        for path in [&workspace, &runtime, &shell] {
            assert!(!acl::has_ace_for_sid(
                &path_string(path),
                profile.sid(),
                acl::ACCESS_ALLOWED_ACE_TYPE
            )
            .unwrap());
        }
        profile.finish().unwrap();
        let descendant = std::fs::read_to_string(workspace.join("descendant"));
        let result = std::fs::read_to_string(workspace.join("success"));
        let outside = std::fs::read_to_string(root.join("outside.txt"));
        let created = root.join("forbidden.txt").exists();
        remove_dir_all(root).unwrap();
        assert_eq!(wait, 0);
        assert_eq!(exit, Ok(0));
        assert_eq!(result.unwrap(), invocation);
        assert_eq!(descendant.unwrap(), invocation);
        assert_eq!(outside.unwrap(), "outside");
        assert!(!created);
        assert_eq!(
            listener.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }

    #[test]
    #[ignore = "executed only by the suspended zero-capability child"]
    fn offline_child_probe() {
        let Ok(id) = std::env::var("KITE_STRICT_PROBE") else {
            return;
        };
        let expected = strict_profile_plan(&id, StrictAppContainerNetwork::Off).unwrap();
        unsafe {
            let sid =
                windows::Win32::Security::Isolation::DeriveAppContainerSidFromAppContainerName(
                    PCWSTR(wide(&expected.name).as_ptr()),
                )
                .unwrap();
            let proof = crate::restricted_token::verify_offline_container(
                windows::Win32::System::Threading::GetCurrentProcess(),
                sid,
            );
            let _ = FreeSid(sid);
            proof.unwrap();
        }
        let work = std::env::current_dir().unwrap();
        assert!(work.ends_with(format!("kite-offline-{id}/workspace")));
        let root = work.parent().unwrap();
        let address: std::net::SocketAddr = std::fs::read_to_string("endpoint")
            .unwrap()
            .parse()
            .unwrap();
        assert!(address.ip().is_loopback());
        assert_eq!(
            std::fs::read(root.join("outside.txt")).unwrap_err().kind(),
            std::io::ErrorKind::PermissionDenied
        );
        assert_eq!(
            std::fs::File::create_new(root.join("forbidden.txt"))
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::PermissionDenied
        );
        assert!(
            std::net::TcpStream::connect_timeout(&address, std::time::Duration::from_secs(2))
                .is_err()
        );
        if std::env::var_os("KITE_CHILD_DEPTH").is_some() {
            std::fs::write("descendant", id).unwrap();
            return;
        }
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "appcontainer_profile::tests::offline_child_probe",
                "--test-threads=1",
            ])
            .env("KITE_CHILD_DEPTH", "1")
            .status()
            .unwrap();
        assert!(status.success());
        std::fs::write("success", id).unwrap();
    }

    fn unique_test_suffix() -> u128 {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock after Unix epoch")
            .as_nanos();
        nanos ^ u128::from(std::process::id()) ^ u128::from(COUNTER.fetch_add(1, Ordering::Relaxed))
    }

    fn path_string(path: &PathBuf) -> String {
        path.to_string_lossy().to_string()
    }
}
