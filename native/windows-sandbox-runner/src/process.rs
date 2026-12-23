//! The trusted adapter selects the identity after authorization. No executable,
//! shell syntax, caller environment or implicit token fallback is chosen here.
use crate::{
    appcontainer_profile::TransientStrictAppContainerProfile,
    restricted_token::{self, CapabilitySid, RestrictedProcess, RestrictedToken},
};
use windows::Win32::Foundation::HANDLE;

pub enum Identity<'a> {
    Restricted(&'a RestrictedToken, &'a [CapabilitySid]),
    Container(&'a TransientStrictAppContainerProfile),
    ApprovedUser,
}
pub struct Launch<'a> {
    pub image: &'a str,
    pub command_line: &'a str,
    pub cwd: &'a str,
    pub environment: &'a [u16],
    pub streams: [HANDLE; 3],
}
impl Launch<'_> {
    pub fn start(self, job: HANDLE, identity: Identity<'_>) -> Result<RestrictedProcess, String> {
        let [input, output, error] = self.streams;
        match identity {
            Identity::Restricted(token, sids) => restricted_token::spawn_restricted_in_job(
                token,
                sids,
                job,
                self.image,
                self.command_line,
                self.cwd,
                self.environment,
                input,
                output,
                error,
            ),
            Identity::Container(profile) => restricted_token::spawn_with_job_identity(
                job,
                self.image,
                self.command_line,
                self.cwd,
                self.environment,
                input,
                output,
                error,
                Some(profile),
            ),
            Identity::ApprovedUser => restricted_token::spawn_current_user_in_job(
                job,
                self.image,
                self.command_line,
                self.cwd,
                self.environment,
                input,
                output,
                error,
            ),
        }
        .map_err(|e| e.to_string())
    }
}
