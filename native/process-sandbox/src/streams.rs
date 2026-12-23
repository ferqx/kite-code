use super::*;
use std::io::{pipe, PipeReader, PipeWriter};
use std::sync::{
    atomic::AtomicUsize,
    mpsc::{SyncSender, TrySendError},
    Arc,
};
use std::thread::{self, JoinHandle};

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Stream {
    Stdout,
    Stderr,
}
pub type Chunk = (Stream, Vec<u8>);
pub(crate) struct Pipes {
    pub stdin: PipeReader,
    pub stdout: PipeWriter,
    pub stderr: PipeWriter,
}
pub struct Streams<'a> {
    pub input: &'a [u8],
    pub output_limit: usize,
    /// Never call consumer code on an I/O worker. A disconnected or full
    /// bounded queue stops the invocation instead of blocking its cleanup.
    pub output: Option<SyncSender<Chunk>>,
}
fn drain(
    mut pipe: PipeReader,
    kind: Stream,
    output: Option<SyncSender<Chunk>>,
    remaining: Arc<AtomicUsize>,
) -> Result<()> {
    let mut buffer = [0u8; 8192];
    loop {
        let len = match pipe.read(&mut buffer) {
            Ok(0) => return Ok(()),
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(ioerr(e)),
        };
        let available = remaining
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                Some(n.saturating_sub(len))
            })
            .unwrap();
        let admitted = available.min(len);
        if let Some(tx) = &output {
            if admitted > 0 {
                tx.try_send((kind, buffer[..admitted].to_vec()))
                    .map_err(|e| match e {
                        TrySendError::Full(_) => "stream_backpressure",
                        TrySendError::Disconnected(_) => "stream_closed",
                    })?;
            }
        }
        if admitted < len {
            return Err("output_limit".into());
        }
    }
}
fn worker(
    stop: Arc<AtomicBool>,
    action: impl FnOnce() -> Result<()> + Send + 'static,
) -> Result<JoinHandle<Result<()>>> {
    thread::Builder::new()
        .spawn(move || {
            let result = action();
            if result.is_err() {
                stop.store(true, Ordering::Release)
            }
            result
        })
        .map_err(ioerr)
}
impl Streams<'_> {
    pub(crate) fn validate(&self) -> Result<()> {
        if self.input.len() > 8 * 1024 * 1024 || self.output_limit > 64 * 1024 * 1024 {
            return Err("stream_limits_invalid".into());
        }
        Ok(())
    }
    pub(crate) fn run<T>(
        self,
        start: impl FnOnce(Pipes, &AtomicBool) -> Result<T>,
        reusable: &mut bool,
    ) -> Result<T> {
        self.validate()?;
        let (stdin, mut writer) = pipe().map_err(ioerr)?;
        let (out, stdout) = pipe().map_err(ioerr)?;
        let (err, stderr) = pipe().map_err(ioerr)?;
        let stop = Arc::new(AtomicBool::new(false));
        let remaining = Arc::new(AtomicUsize::new(self.output_limit));
        let input = self.input.to_vec();
        let mut workers = Vec::new();
        let result = (|| {
            workers.push(worker(stop.clone(), move || {
                match writer.write_all(&input) {
                    Ok(()) => Ok(()),
                    Err(e) if e.kind() == io::ErrorKind::BrokenPipe => Ok(()),
                    Err(e) => Err(ioerr(e)),
                }
            })?);
            for (reader, kind) in [(out, Stream::Stdout), (err, Stream::Stderr)] {
                let budget = remaining.clone();
                let tx = self.output.clone();
                workers.push(worker(stop.clone(), move || {
                    drain(reader, kind, tx, budget)
                })?);
            }
            *reusable = false;
            let value = start(
                Pipes {
                    stdin,
                    stdout,
                    stderr,
                },
                &stop,
            )?;
            *reusable = true;
            Ok::<T, String>(value)
        })();
        let deadline = Instant::now() + Duration::from_secs(2);
        while workers.iter().any(|w| !w.is_finished()) {
            if Instant::now() >= deadline {
                *reusable = false;
                return Err("stream_cleanup_unknown".into());
            }
            thread::sleep(Duration::from_millis(1));
        }
        let mut failure = None;
        for handle in workers {
            match handle.join() {
                Ok(Ok(())) => (),
                Ok(Err(e)) => {
                    failure.get_or_insert(e);
                }
                Err(_) => {
                    *reusable = false;
                    return Err("stream_worker_failed".into());
                }
            }
        }
        let value = result?;
        if let Some(message) = failure {
            return Err(message);
        }
        Ok(value)
    }
}
