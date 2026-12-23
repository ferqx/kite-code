use super::*;
use std::io::{pipe, PipeReader, PipeWriter};
use std::sync::atomic::AtomicUsize;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Stream {
    Stdout,
    Stderr,
}
pub(crate) struct Pipes {
    pub stdin: PipeReader,
    pub stdout: PipeWriter,
    pub stderr: PipeWriter,
}
pub struct Streams<'a> {
    pub input: &'a [u8],
    pub output_limit: usize,
    /// Called on the corresponding reader thread. Return false to stop the job.
    pub output: &'a (dyn Fn(Stream, &[u8]) -> bool + Sync),
}
impl Streams<'_> {
    pub(crate) fn run<T>(&self, start: impl FnOnce(Pipes, &AtomicBool) -> Result<T>) -> Result<T> {
        if self.input.len() > 8 * 1024 * 1024 || self.output_limit > 64 * 1024 * 1024 {
            return Err("stream_limits_invalid".into());
        }
        let (stdin, mut writer) = pipe().map_err(ioerr)?;
        let (out, stdout) = pipe().map_err(ioerr)?;
        let (err, stderr) = pipe().map_err(ioerr)?;
        let stop = AtomicBool::new(false);
        let remaining = AtomicUsize::new(self.output_limit);
        let drain = |mut reader: PipeReader, kind| {
            let mut buffer = [0u8; 8192];
            loop {
                let len = match reader.read(&mut buffer) {
                    Ok(0) => return Ok(()),
                    Ok(n) => n,
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(e) => {
                        stop.store(true, Ordering::Release);
                        return Err(ioerr(e));
                    }
                };
                let available = remaining
                    .fetch_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                        Some(n.saturating_sub(len))
                    })
                    .unwrap();
                let admitted = available.min(len);
                if admitted > 0 && !(self.output)(kind, &buffer[..admitted]) {
                    stop.store(true, Ordering::Release);
                    return Err("stream_closed".into());
                }
                if admitted < len {
                    stop.store(true, Ordering::Release);
                    return Err("output_limit".into());
                }
            }
        };
        std::thread::scope(|scope| {
            let input = self.input;
            let sending = scope.spawn(move || writer.write_all(input));
            let output = scope.spawn(|| drain(out, Stream::Stdout));
            let errors = scope.spawn(|| drain(err, Stream::Stderr));
            let result = start(
                Pipes {
                    stdin,
                    stdout,
                    stderr,
                },
                &stop,
            );
            let sent = sending.join().map_err(|_| "input_worker")?;
            let read = output.join().map_err(|_| "output_worker")?;
            let diagnostics = errors.join().map_err(|_| "error_worker")?;
            let value = result?;
            read?;
            diagnostics?;
            if let Err(error) = sent {
                if error.kind() != io::ErrorKind::BrokenPipe {
                    return Err(ioerr(error));
                }
            }
            Ok(value)
        })
    }
}
