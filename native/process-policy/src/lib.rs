//! Policy primitives for trusted, already-authorized roots and host-owned sockets.
//! No command text or language decisions enter here.
use std::path::{Component, Path};
pub mod seatbelt;

pub fn directory_filters(roots: &[String]) -> Result<String, &'static str> {
    if roots.is_empty() || roots.len() > 256 {
        return Err("invalid_process_roots");
    }
    let mut result = Vec::new();
    for name in roots {
        let path = Path::new(name);
        if !path.is_absolute()
            || path.parent().is_none()
            || name.len() > 4096
            || name.chars().any(char::is_control)
            || path
                .components()
                .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
            || name.split('/').any(|p| p == "." || p == "..")
        {
            return Err("invalid_process_root");
        }
        result.push(format!(
            "(subpath \"{}\")",
            name.replace('\\', "\\\\").replace('"', "\\\"")
        ));
    }
    Ok(result.join(" "))
}
pub fn loopback_endpoint(address: &str, port: u32) -> Result<u16, &'static str> {
    if address != "127.0.0.1" || !(1024..=65535).contains(&port) {
        return Err("invalid_loopback_endpoint");
    }
    Ok(port as u16)
}
pub fn proxy_rule(port: u32) -> Result<String, &'static str> {
    let endpoint = loopback_endpoint("127.0.0.1", port)?;
    Ok(format!(
        r#"(allow network-outbound (remote tcp "localhost:{endpoint}"))"#
    ))
}

/// Validate before DNS. Resolution and public-address checks stay with the
/// host that opens the connection, never with the child process.
pub fn tunnel_host(authority: &str) -> Result<String, &'static str> {
    let host = authority.strip_suffix(":443").ok_or("egress_denied")?;
    if host.len() > 253
        || !host.contains('.')
        || host.split('.').any(|label| {
            label.is_empty()
                || label.len() > 63
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return Err("egress_denied");
    }
    let host = host.to_ascii_lowercase();
    match host.rsplit('.').next() {
        Some("localhost" | "local" | "internal" | "home" | "test" | "invalid" | "onion") => {
            Err("egress_denied")
        }
        _ => Ok(host),
    }
}
