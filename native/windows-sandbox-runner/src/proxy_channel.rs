//! One pipe pair per Job, one independently authenticated CONNECT per stream.
//! The container can select a stream number, never the host socket address.
use std::{
    collections::HashMap,
    io::{self, Read, Write},
    net::{Ipv4Addr, Shutdown, TcpListener, TcpStream},
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};

const OPEN: u16 = u16::MAX;
const CHUNK: usize = 16384;
const MAX_CONNECTIONS: usize = 16;
const MAX_REQUESTS: u16 = 128;
struct Route {
    socket: TcpStream,
    read_ended: bool,
    write_ended: bool,
}
type Routes = Arc<Mutex<HashMap<u16, Route>>>;

fn finish(routes: &Routes, id: u16, read: bool) {
    if let Ok(mut all) = routes.lock() {
        if let Some(route) = all.get_mut(&id) {
            if read {
                route.read_ended = true;
            } else {
                route.write_ended = true;
                let _ = route.socket.shutdown(Shutdown::Write);
            }
            if route.read_ended && route.write_ended {
                all.remove(&id);
            }
        }
    }
}

fn send<W: Write>(out: &Mutex<W>, id: u16, len: u16, bytes: &[u8]) -> io::Result<()> {
    let mut out = out.lock().map_err(|_| io::ErrorKind::BrokenPipe)?;
    out.write_all(&id.to_le_bytes())?;
    out.write_all(&len.to_le_bytes())?;
    out.write_all(bytes)?;
    out.flush()
}

fn pump<W: Write>(mut socket: TcpStream, id: u16, routes: Routes, out: Arc<Mutex<W>>) {
    let mut buf = [0; CHUNK];
    while let Ok(n) = socket.read(&mut buf) {
        if n == 0 || send(&out, id, n as u16, &buf[..n]).is_err() {
            break;
        }
    }
    let _ = send(&out, id, 0, &[]);
    // A request may close its write half before the response arrives.
    finish(&routes, id, true);
}

fn frame(input: &mut impl Read, buf: &mut [u8; CHUNK]) -> io::Result<(u16, u16)> {
    let mut header = [0; 4];
    input.read_exact(&mut header)?;
    let id = u16::from_le_bytes([header[0], header[1]]);
    let n = u16::from_le_bytes([header[2], header[3]]);
    if id == 0 || id > MAX_REQUESTS || n != OPEN && usize::from(n) > CHUNK {
        return Err(io::ErrorKind::InvalidData.into());
    }
    if n != OPEN {
        input.read_exact(&mut buf[..n as usize])?;
    }
    Ok((id, n))
}

fn deliver(routes: &Routes, id: u16, bytes: &[u8]) -> io::Result<()> {
    if bytes.is_empty() {
        finish(routes, id, false);
        return Ok(());
    }
    let socket = routes
        .lock()
        .map_err(|_| io::ErrorKind::BrokenPipe)?
        .get(&id)
        .filter(|route| !route.write_ended)
        .map(|route| route.socket.try_clone())
        .transpose()?;
    if let Some(mut socket) = socket {
        if socket.write_all(bytes).is_err() {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }
    Ok(())
}

fn add(routes: &Routes, id: u16, stream: &TcpStream) -> io::Result<bool> {
    let mut all = routes.lock().map_err(|_| io::ErrorKind::BrokenPipe)?;
    if all.len() >= MAX_CONNECTIONS {
        return Ok(false);
    }
    stream.set_write_timeout(Some(Duration::from_secs(3)))?;
    stream.set_read_timeout(Some(Duration::from_secs(31)))?;
    all.insert(
        id,
        Route {
            socket: stream.try_clone()?,
            read_ended: false,
            write_ended: false,
        },
    );
    Ok(true)
}

fn stop(routes: &Routes) {
    if let Ok(mut all) = routes.lock() {
        for (_, s) in all.drain() {
            let _ = s.socket.shutdown(Shutdown::Both);
        }
    }
}

pub fn serve_host(mut input: impl Read, output: impl Write + Send, port: u16) -> io::Result<()> {
    let routes = Routes::default();
    let out = Arc::new(Mutex::new(output));
    thread::scope(|scope| {
        let mut buf = [0; CHUNK];
        let mut last = 0;
        let result = (|| loop {
            let (id, n) = frame(&mut input, &mut buf)?;
            if n == OPEN {
                if id <= last {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                last = id;
                let stream = TcpStream::connect_timeout(
                    &(Ipv4Addr::LOCALHOST, port).into(),
                    Duration::from_secs(1),
                );
                if let Ok(socket) = stream {
                    if add(&routes, id, &socket)? {
                        let (routes, out) = (routes.clone(), out.clone());
                        thread::Builder::new()
                            .spawn_scoped(scope, move || pump(socket, id, routes, out))?;
                        continue;
                    }
                }
                send(&out, id, 0, &[])?;
            } else {
                deliver(&routes, id, &buf[..n as usize])?;
            }
        })();
        stop(&routes);
        result
    })
}

pub fn serve_guest(
    listener: TcpListener,
    mut input: impl Read + Send + 'static,
    output: impl Write + Send + 'static,
) -> io::Result<()> {
    let routes = Routes::default();
    let out = Arc::new(Mutex::new(output));
    let sockets = routes.clone();
    thread::Builder::new().spawn(move || {
        let mut buf = [0; CHUNK];
        while let Ok((id, n)) = frame(&mut input, &mut buf) {
            if n == OPEN || deliver(&sockets, id, &buf[..n as usize]).is_err() {
                break;
            }
        }
        stop(&sockets);
    })?;
    for id in 1..=MAX_REQUESTS {
        let (socket, _) = listener.accept()?;
        if add(&routes, id, &socket)? {
            send(&out, id, OPEN, &[])?;
            let (routes, out) = (routes.clone(), out.clone());
            thread::Builder::new().spawn(move || pump(socket, id, routes, out))?;
        }
    }
    // Keep the listener bound. Never allow another process to inherit the port.
    for socket in listener.incoming() {
        drop(socket?);
    }
    Ok(())
}
