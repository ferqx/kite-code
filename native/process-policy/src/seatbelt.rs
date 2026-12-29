//! Compile trusted grants, never shell text or caller-provided policy fragments.
use std::fmt::Write;
use std::path::Path;

const WRITE: &str = "file-write* file-write-create file-write-unlink file-ioctl";
const BASE: &str = include_str!("base.sb");

fn filter(kind: &str, s: &str) -> Result<String, &'static str> {
    if !s.starts_with('/')
        || s.len() > 4096
        || (kind == "subpath" && s == "/")
        || s.split('/').any(|part| matches!(part, "." | ".."))
        || s.chars().any(char::is_control)
    {
        return Err("invalid_process_root");
    }
    Ok(format!(
        "({kind} \"{}\")",
        s.replace('\\', "\\\\").replace('"', "\\\"")
    ))
}

fn paths(subpaths: &[String], literals: &[String]) -> Result<String, &'static str> {
    let mut filters = Vec::new();
    for (kind, list) in [("subpath", subpaths), ("literal", literals)] {
        for path in list {
            filters.push(filter(kind, path)?);
        }
    }
    Ok(filters.join(" "))
}

pub fn compile(
    groups: &[Vec<String>],
    fork: bool,
    full: bool,
    network: &str,
    port: u32,
    source: Option<&str>,
) -> Result<String, &'static str> {
    // Only the host can designate its freshly allocated per-attempt directory.
    // All other temp roots (including shared scratch) remain non-executable.
    // An exact grant may narrow only its designated private root.
    // Count every supplied path, including the resource and executable grants.
    if groups.iter().map(Vec::len).sum::<usize>() > 8192 {
        return Err("invalid_profile");
    }
    let (groups, resource_root, inputs) = match groups {
        [core @ .., root, files] if core.len() == 19 && root.len() == 1 => (core, root.first(), files.as_slice()),
        other => (other, None, &[][..]),
    };
    let (groups, executable_temp) = match groups {
        [core @ .., grant] if core.len() == 18 && grant.is_empty() => (core, None),
        [core @ .., grant] if core.len() == 18 => (core, Some(grant.as_slice())),
        other => (other, None),
    };
    let [read, read_files, metadata, maps, map_files, writes, create, locked, locked_files, private, denied_files, missing, ancestors, temp, hidden, source_ancestors, managed, managed_parents] =
        groups
    else {
        return Err("invalid_profile");
    };
    // One verified identity can have multiple literal names. The host bounds
    // identities and the serialized policy separately from this path budget.
    if temp.is_empty() {
        return Err("invalid_profile");
    }
    // The host creates a fresh temporary directory per attempt. Tag default
    // denials (also inherited by descendants) without exposing the path.
    let mut p = String::from(BASE);
    if let Some(tag) = Path::new(&temp[0]).file_name().and_then(|s| s.to_str()) {
        if tag.starts_with("kite-host-job-")
            && tag.len() <= 64
            && tag.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            p = p.replace(
                "(deny default)",
                &format!(r#"(deny default (with message "{tag}"))"#),
            );
        }
    }
    p.push_str(if fork {
        "(allow process-fork)\n"
    } else {
        "(deny process-fork)\n"
    });
    let mut rule = |op: &str, filters: String| {
        if !filters.is_empty() {
            let _ = writeln!(p, "({op} {filters})");
        }
    };
    if read.is_empty() {
        rule("allow", "file-read* file-read-metadata".into());
    } else {
        rule("allow file-read*", paths(read, read_files)?);
        rule("allow file-read-metadata", paths(&[], metadata)?);
    }
    let denied_temp = if let Some(grant) = executable_temp {
        if !fork || full || grant != &temp[..1] || !writes.contains(&temp[0]) {
            return Err("invalid_profile");
        }
        rule("allow file-map-executable", paths(grant, &[])?);
        &temp[1..]
    } else {
        temp.as_slice()
    };
    rule("deny file-read*", paths(hidden, &[])?);
    if full {
        rule("allow", "file-map-executable".into());
        rule("allow", WRITE.into());
    } else {
        if writes.is_empty() {
            return Err("invalid_profile");
        }
        rule("allow file-map-executable", paths(maps, map_files)?);
        rule(&format!("allow {WRITE}"), paths(writes, &[])?);
        rule("allow file-write-create", paths(&[], create)?);
        rule("allow file-write*", paths(managed, &[])?);
        rule("allow file-write-create", paths(&[], managed_parents)?);
    }
    rule(&format!("deny {WRITE}"), paths(locked, locked_files)?);
    for root in private {
        let mut denied = filter("subpath", root)?;
        if let Some(tree) = source.filter(|tree| Path::new(tree).starts_with(root)) {
            let exceptions = paths(&[tree.to_string()], source_ancestors)?;
            denied = format!("(require-all {denied} (require-not (require-any {exceptions})))");
        }
        if resource_root == Some(root) && !inputs.is_empty() {
            let files: Vec<_> = inputs
                .iter()
                .filter(|p| Path::new(p).starts_with(root))
                .cloned()
                .collect();
            if !files.is_empty() {
                let allowed = paths(&[], &files)?;
                denied = format!("(require-all {denied} (require-not (require-any {allowed})))");
            }
        }
        rule("deny file-read* file-read-metadata", denied);
    }
    rule(
        "deny file-read-data file-read-xattr",
        paths(&[], source_ancestors)?,
    );
    rule(
        &format!("deny process-exec file-map-executable {WRITE}"),
        paths(private, &[])?,
    );
    rule(
        &format!("deny file-read* file-read-metadata process-exec file-map-executable {WRITE}"),
        paths(denied_files, &[])?,
    );
    rule("deny file-write-create", paths(&[], missing)?);
    rule("deny file-write-unlink", paths(&[], ancestors)?);
    rule(
        "deny process-exec file-map-executable",
        paths(denied_temp, &[])?,
    );
    match (network, port) {
        ("none", 0) | ("proxy", 0) => p.push_str("(deny network*)"),
        ("proxy", n) => {
            p.push_str(&super::proxy_rule(n)?);
            // System curl consults this service to verify the peer certificate.
            // The only network endpoint remains the job's loopback proxy.
            p.push_str("\n(allow mach-lookup (global-name \"com.apple.TrustEvaluationAgent\"))");
        }
        ("localhost", 0) => p.push_str(r#"(allow network-outbound (remote ip "localhost:*"))"#),
        ("loopback", 0) if fork && !full => p.push_str(
            r#"(allow network-bind network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))"#,
        ),
        ("internet", 0) => p.push_str("(allow network*)"),
        _ => return Err("invalid_network_scope"),
    }
    if !full {
        p.push_str("\n(deny network-bind (local unix-socket))\n(deny network-outbound (remote unix-socket))");
    }
    if p.len() > 128 * 1024 {
        return Err("host_shell_profile_too_large");
    }
    Ok(p)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recovery_is_local_to_the_requested_resource() {
        let mut groups = vec![vec![]; 18];
        groups[5] = vec!["/job".into()];
        groups[13] = vec!["/job".into(), "/scratch".into()];
        let plain = compile(&groups, true, false, "none", 0, None).unwrap();
        assert!(plain.contains("(deny process-exec file-map-executable (subpath \"/job\")"));
        groups.push(vec!["/scratch".into()]);
        assert!(compile(&groups, true, false, "none", 0, None).is_err());
        groups[18] = vec!["/job".into()];
        let profile = compile(&groups, true, false, "loopback", 0, None).unwrap();
        assert!(profile.contains("(deny process-exec file-map-executable (subpath \"/scratch\")"));
        assert!(profile.contains("(allow network-bind network-inbound (local ip \"localhost:*\")"));
        assert!(!profile.contains("(allow network*)"));
        assert!(compile(&groups, false, false, "loopback", 0, None).is_err());
    }

    #[test]
    fn selected_input_cannot_exempt_another_private_root() {
        let mut groups = vec![vec![]; 21];
        groups[5] = vec!["/work".into()];
        groups[9] = vec!["/store".into(), "/private".into()];
        groups[13] = vec!["/tmp/job".into()];
        groups[19] = vec!["/store".into()];
        groups[20] = vec![
            "/store/a/input-file".into(),
            "/private/ignored".into(),
        ];
        let profile = compile(&groups, true, false, "none", 0, None).unwrap();
        assert!(profile.contains("(literal \"/store/a/input-file\")"));
        assert!(!profile.contains("/private/ignored"));
        assert!(profile.contains("(deny file-read* file-read-metadata (subpath \"/private\")"));
    }

    #[test]
    fn profile_inputs_are_data() {
        let mut groups = vec![vec![]; 18];
        groups[0] = vec!["/read".into()];
        groups[5] = vec!["/write".into()];
        groups[13] = vec!["/scratch".into()];
        let profile = compile(&groups, false, false, "none", 0, None).unwrap();
        assert!(profile.contains("(deny process-fork)") && profile.contains("(deny network*)"));
        assert!(compile(&groups, true, false, "none", 1443, None).is_err());
        let proxy = compile(&groups, true, false, "proxy", 1443, None).unwrap();
        assert!(proxy.contains("localhost:1443"));
        assert!(proxy.contains("com.apple.TrustEvaluationAgent"));
        assert!(!proxy.contains("(allow network*)"));
        assert!(!profile.contains("com.apple.TrustEvaluationAgent"));
        groups[5] = vec!["/a/../b".into()];
        assert!(compile(&groups, false, false, "none", 0, None).is_err());
    }
}
