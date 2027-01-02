use crate::fail;
use kite_process_sandbox::system_image;
use napi::{
    Env, Result, Task,
    bindgen_prelude::{AsyncTask, Buffer},
};
use napi_derive::napi;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

#[napi]
pub fn console_digest(name: String) -> Option<String> {
    system_image::digest(&name).ok()
}

#[napi(object)]
pub struct ConsoleResult {
    pub code: i32,
    pub stdout: Buffer,
    pub stderr: Buffer,
    pub output: Option<Buffer>,
    pub projected: bool,
    pub mapped_files: u32,
    pub mapped_bytes: u32,
    pub inspected_entries: u32,
    pub directory_entries: u32,
    pub leased_objects: u32,
    pub network_guard: bool,
    pub resource_handles: u32,
    pub profile_ms: f64,
    pub grant_ms: f64,
    pub revoke_ms: f64,
}
#[napi(object)]
pub struct ModuleIdentity {
    pub path: String,
    pub digest: String,
}
#[napi(object)]
pub struct Original {
    pub system_image: bool,
    pub proxy: Option<String>,
    pub runner_digest: Option<String>,
    pub runner_path: Option<String>,
    pub modules: Vec<ModuleIdentity>,
    pub control: String,
    pub root: String,
    pub cwd: String,
    pub files: Vec<String>,
    pub identities: Vec<String>,
}
pub struct Execution {
    original: Option<Original>,
    interpreter: bool,
    name: String,
    digest: String,
    args: Vec<String>,
    inputs: Vec<(String, Vec<u8>)>,
    output: Option<String>,
    stop: Arc<AtomicBool>,
}
impl Task for Execution {
    type Output = system_image::Completion;
    type JsValue = ConsoleResult;
    fn compute(&mut self) -> Result<Self::Output> {
        if let Some(view) = &self.original {
            if view.files.len() != view.identities.len()
                || !self.inputs.is_empty()
                || self.output.is_some()
            {
                return Err(fail("invalid_view"));
            }
            let entries = view
                .files
                .iter()
                .cloned()
                .zip(view.identities.iter().cloned())
                .collect::<Vec<_>>();
            return system_image::execute_original(
                std::path::Path::new(&view.control),
                &view.root,
                &view.cwd,
                &self.name,
                &self.digest,
                &self.args,
                &entries,
                view.system_image,
                true,
                &view
                    .modules
                    .iter()
                    .map(|m| (m.path.clone(), m.digest.clone()))
                    .collect::<Vec<_>>(),
                match (&view.proxy, &view.runner_path, &view.runner_digest) {
                    (None, None, None) => None,
                    (Some(url), Some(path), Some(hash)) => {
                        Some((url.as_str(), path.as_str(), hash.as_str()))
                    }
                    _ => return Err(fail("proxy_scope_denied")),
                },
                &self.stop,
            )
            .map_err(|e| fail(&e));
        }
        system_image::execute_private(
            &self.name,
            &self.digest,
            &self.args,
            &self.inputs,
            self.output.as_deref(),
            self.interpreter,
            &self.stop,
        )
        .map_err(|e| fail(&e))
    }
    fn resolve(&mut self, _: Env, value: Self::Output) -> Result<Self::JsValue> {
        let s = value.stages;
        Ok(ConsoleResult {
            code: value.code,
            stdout: value.stdout.into(),
            stderr: value.stderr.into(),
            output: value.output.map(Buffer::from),
            projected: value.projected,
            mapped_files: value.mapped_files as u32,
            mapped_bytes: value.mapped_bytes as u32,
            inspected_entries: value.inspected_entries as u32,
            directory_entries: value.directory_entries as u32,
            leased_objects: value.leased_objects as u32,
            network_guard: s.network_guard,
            resource_handles: value.resource_handles as u32,
            profile_ms: s.profile.as_secs_f64() * 1000.,
            grant_ms: s.grant.as_secs_f64() * 1000.,
            revoke_ms: s.revoke.as_secs_f64() * 1000.,
        })
    }
}

#[napi]
pub struct ConsoleExecution {
    stop: Arc<AtomicBool>,
    started: bool,
}
#[napi]
impl ConsoleExecution {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            stop: Arc::new(AtomicBool::new(false)),
            started: false,
        }
    }
    #[napi]
    pub fn stop(&self) {
        self.stop.store(true, Ordering::Release);
    }
    #[napi]
    pub fn start(
        &mut self,
        name: String,
        digest: String,
        args: Vec<String>,
        names: Vec<String>,
        bytes: Vec<Buffer>,
        output: Option<String>,
        original: Option<Original>,
        interpreter: Option<bool>,
    ) -> Result<AsyncTask<Execution>> {
        if self.started
            || names.len() != bytes.len()
            || names.len() > 16
            || bytes.iter().map(|b| b.len()).sum::<usize>() > 8 * 1024 * 1024
        {
            return Err(fail("invalid_process_request"));
        }
        self.started = true;
        Ok(AsyncTask::new(Execution {
            original,
            interpreter: interpreter.unwrap_or(false),
            name,
            digest,
            args,
            inputs: names
                .into_iter()
                .zip(bytes.into_iter().map(|b| b.to_vec()))
                .collect(),
            output,
            stop: self.stop.clone(),
        }))
    }
}

#[napi]
pub fn windows_sandbox_enabled() -> Result<bool> {
    kite_process_sandbox::sandbox_enabled().ok_or_else(|| fail("invalid_configuration"))
}

pub struct GuardStatus {
    decision: Option<bool>,
}
impl Task for GuardStatus {
    type Output = u32;
    type JsValue = u32;
    fn compute(&mut self) -> Result<u32> {
        Ok(kite_process_sandbox::check_guard(self.decision))
    }
    fn resolve(&mut self, _: Env, value: u32) -> Result<u32> {
        Ok(value)
    }
}
#[napi]
pub fn guard_status(decision: Option<bool>) -> AsyncTask<GuardStatus> {
    AsyncTask::new(GuardStatus { decision })
}
