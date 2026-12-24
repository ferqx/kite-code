//! The only host connection is to the already authenticated per-Job CONNECT
//! proxy. The peer is another offline process in the *same* Job. It has no
//! authority over the host destination, DNS, service or firewall.
use super::*;
use kite_windows_runner::{
    appcontainer_profile::TransientStrictAppContainerProfile,
    network_guard,
    process::{Identity, Launch},
    quote_argument, sha256_reader,
};
use std::{
    net::{Ipv4Addr, Shutdown, TcpStream},
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    thread,
};
use windows::Win32::{
    Foundation::{SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT},
    Storage::FileSystem::{FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ},
    System::Pipes::PeekNamedPipe,
};

pub(super) struct Channel {
    pub url: String,
    socket: TcpStream,
    workers: Vec<thread::JoinHandle<()>>,
}
impl Drop for Channel {
    fn drop(&mut self) {
        let _ = self.socket.shutdown(Shutdown::Both);
    }
}
impl Channel {
    // The caller confirms Job emptiness first, so all remote pipe ends are closed.
    pub fn close(mut self) -> Result<()> {
        let _ = self.socket.shutdown(Shutdown::Both);
        for worker in self.workers.drain(..) {
            worker.join().map_err(|_| "proxy_cleanup_unknown")?;
        }
        Ok(())
    }
}

pub(super) fn open(
    job: HANDLE,
    profile: &TransientStrictAppContainerProfile,
    env: &BTreeMap<String, String>,
    url: &str,
    digest: &str,
    cancel: &AtomicBool,
) -> Result<Channel> {
    let (secret, port) = url
        .strip_prefix("http://job:")
        .and_then(|s| s.split_once("@127.0.0.1:"))
        .ok_or("invalid_proxy")?;
    if secret.len() != 48 || !secret.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid_proxy".into());
    }
    let port = kite_process_policy::loopback_endpoint(
        "127.0.0.1",
        port.parse().map_err(|_| "invalid_proxy")?,
    )?;
    let path = network_guard::target().ok_or("proxy_image_missing")?;
    let image = File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(&path)
        .map_err(ioerr)?;
    if !image.metadata().map_err(ioerr)?.is_file()
        || sha256_reader(&image).map_err(ioerr)? != digest
    {
        return Err("proxy_image_changed".into());
    }
    let exe = path.to_str().ok_or("proxy_image_invalid")?;
    let cwd = path
        .parent()
        .and_then(Path::to_str)
        .ok_or("proxy_image_invalid")?;
    let socket =
        TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), Duration::from_secs(1))
            .map_err(ioerr)?;
    let (input, mut reply) = io::pipe().map_err(ioerr)?;
    let (mut request, output) = io::pipe().map_err(ioerr)?;
    let (_errors, error) = io::pipe().map_err(ioerr)?;
    let streams = [
        HANDLE(input.as_raw_handle()),
        HANDLE(output.as_raw_handle()),
        HANDLE(error.as_raw_handle()),
    ];
    for handle in streams {
        unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT.0, HANDLE_FLAG_INHERIT) }
            .map_err(|_| "proxy_handles")?;
    }
    let _peer = Launch {
        image: exe,
        command_line: &format!("{} --proxy-channel", quote_argument(exe)),
        cwd,
        environment: &backend::environment(env),
        streams,
    }
    .start(job, Identity::Container(profile))?;
    drop((input, output, error));
    let start = Instant::now();
    loop {
        let mut available = 0;
        unsafe {
            PeekNamedPipe(
                HANDLE(request.as_raw_handle()),
                None,
                0,
                None,
                Some(&mut available),
                None,
            )
        }
        .map_err(|_| "proxy_peer_closed")?;
        if available >= 2 {
            break;
        }
        if cancel.load(Ordering::Acquire) || start.elapsed() >= Duration::from_secs(3) {
            return Err("proxy_not_ready".into());
        }
        thread::sleep(Duration::from_millis(5));
    }
    let mut address = [0; 2];
    request.read_exact(&mut address).map_err(ioerr)?;
    let local =
        kite_process_policy::loopback_endpoint("127.0.0.1", u16::from_le_bytes(address) as u32)?;
    let mut channel = Channel {
        socket,
        workers: Vec::new(),
        url: format!("http://job:{secret}@127.0.0.1:{local}"),
    };
    let mut tx = channel.socket.try_clone().map_err(ioerr)?;
    let mut rx = channel.socket.try_clone().map_err(ioerr)?;
    channel.workers.push(
        thread::Builder::new()
            .spawn(move || {
                let _ = io::copy(&mut request, &mut tx);
                let _ = tx.shutdown(Shutdown::Write);
            })
            .map_err(ioerr)?,
    );
    channel.workers.push(
        thread::Builder::new()
            .spawn(move || {
                let _ = io::copy(&mut rx, &mut reply);
            })
            .map_err(ioerr)?,
    );
    Ok(channel)
}
