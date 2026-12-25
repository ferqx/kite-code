// Deliberately independent of shell parsing. Never reinterpret user input as a program.
use napi_derive::napi;

#[napi(object)]
pub struct PreviewPlan {
    pub directory: String,
    pub port: Option<u32>,
}

#[napi]
pub fn preview_plan(command: String) -> Option<PreviewPlan> {
    let mut words = command.strip_prefix("kite preview ")?.split(' ');
    let directory = words.next()?;
    if !matches!(directory, "dist" | "public" | "build" | "out") {
        return None;
    }
    let port = match words.next() {
        None => None,
        Some("--port") => {
            let input = words.next()?;
            let port = input.parse::<u16>().ok()?;
            if port < 1024 || port.to_string() != input || words.next().is_some() {
                return None;
            }
            Some(u32::from(port))
        }
        _ => return None,
    };
    Some(PreviewPlan {
        directory: directory.to_owned(),
        port,
    })
}

// Restrict URL syntax before any platform path conversion, including Win32
// stream names, devices, trailing dots, traversal and encoded separators.
#[napi]
pub fn preview_mime(path: String) -> Option<String> {
    if path.len() > 1024 || path.split('/').count() > 16 {
        return None;
    }
    for part in path.split('/') {
        if part.is_empty()
            || part.len() > 200
            || part.starts_with('.')
            || part.ends_with('.')
            || !part
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
        {
            return None;
        }
        let base = part.split('.').next()?.to_ascii_lowercase();
        if matches!(
            base.as_str(),
            "con" | "prn" | "nul" | "aux" | "node_modules" | "secrets" | "credentials"
        ) || (base.len() == 4
            && (base.starts_with("com") || base.starts_with("lpt"))
            && base.as_bytes()[3].is_ascii_digit())
        {
            return None;
        }
    }
    Some(
        match path.rsplit('/').next()?.rsplit_once('.')?.1 {
            "html" => "text/html; charset=utf-8",
            "js" | "mjs" => "text/javascript; charset=utf-8",
            "css" => "text/css; charset=utf-8",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "svg" => "image/svg+xml",
            "webp" => "image/webp",
            "gif" => "image/gif",
            "ico" => "image/x-icon",
            "woff2" => "font/woff2",
            "woff" => "font/woff",
            "wasm" => "application/wasm",
            _ => return None,
        }
        .to_owned(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn narrow_get_and_external_outputs_stay_managed() {
        assert_eq!(
            sandbox_route(
                "node task.js".into(),
                "none".into(),
                vec!["input.txt".into()],
                vec![]
            ),
            "script"
        );
        let output = if cfg!(windows) {
            r"C:\Users\tester\report.txt"
        } else {
            "/tmp/report.txt"
        };
        for (cmd, network, result) in [
            ("node server.js", "preview", "preview"),
            ("node server.cjs --port 8080", "preview", "preview"),
            ("node server.js --port 80", "preview", "deny"),
            ("node server.js && whoami", "preview", "deny"),
            ("kite get http://localhost:8080/", "localhost", "get"),
            ("kite get https://example.org/", "public", "get"),
            ("kite get http://10.0.0.1/", "localhost", "deny"),
            ("kite get https://example.org/", "localhost", "deny"),
            ("kite get https://example.org/", "internet", "deny"),
        ] {
            assert_eq!(
                sandbox_route(cmd.into(), network.into(), vec![], vec![]),
                result
            );
        }
        for bad in [
            "/tmp/.config/file.txt",
            "../output.txt",
            r"\\server\docs\output.txt",
            "report.txt:secret",
            "other/data.txt",
        ] {
            assert_eq!(
                sandbox_route(
                    "kite run a.cjs".into(),
                    "none".into(),
                    vec![],
                    vec![bad.into()]
                ),
                "deny"
            );
        }
        assert_eq!(
            sandbox_route(
                "kite run a.cjs".into(),
                "none".into(),
                vec![],
                vec![output.into()]
            ),
            "script"
        );
    }
    #[test]
    fn restricted_routes_never_fallback_to_a_process() {
        let route = |cmd: &str, net: &str, paths: Vec<String>| {
            sandbox_route(cmd.into(), net.into(), paths, vec![])
        };
        assert_eq!(
            route("kite run task.js", "none", vec!["data.json".into()]),
            "script"
        );
        assert_eq!(route("kite dev dist", "preview", vec![]), "preview");
        for path in ["../a.txt", "con.txt", "a.txt:stream", "secret.json"] {
            assert_eq!(route("kite run task.js", "none", vec![path.into()]), "deny");
        }
        assert_eq!(route("kite run task.js", "internet", vec![]), "deny");
        assert_eq!(route("kite run con.js", "none", vec![]), "deny");
        assert_eq!(
            route(
                "kite run fetch.cjs --get https://example.org/",
                "public",
                vec![]
            ),
            "script"
        );
        assert_eq!(
            route(
                "kite run fetch.cjs --get http://localhost:4000/",
                "public",
                vec![]
            ),
            "deny"
        );
        assert_eq!(
            route(
                "kite run fetch.cjs --get https://example.org/",
                "public",
                vec!["secret.txt".into()]
            ),
            "deny"
        );
        assert_eq!(
            route("kite run data.py", "none", vec!["file.csv".into()]),
            "script"
        );
        assert_eq!(route("kite run data.py", "internet", vec![]), "deny");
        assert_eq!(
            route(
                "node main.mjs https://example.com/a https://other.org/b",
                "public",
                vec![]
            ),
            "script"
        );
        assert_eq!(
            route("node main.mjs http://127.0.0.1:5000/a", "public", vec![]),
            "deny"
        );
        assert_eq!(
            route(
                "node main.mjs http://localhost:5000/a http://localhost:5000/b",
                "localhost",
                vec![]
            ),
            "deny"
        );
        assert_eq!(
            route(
                "kite run main.py --fetch https://example.org/data",
                "public",
                vec![]
            ),
            "script"
        );
        for cmd in [
            "pnpm dev",
            "yarn dev --port 8081",
            "npm run dev -- --port 5000",
        ] {
            assert_eq!(route(cmd, "preview", vec![]), "preview");
        }
        for cmd in [
            "pnpm dev --host 0.0.0.0",
            "npm run dev --port 5000",
            "yarn dev --port 80",
        ] {
            assert_eq!(route(cmd, "preview", vec![]), "deny");
        }
        assert_eq!(route("vite", "preview", vec![]), "preview");
        assert_eq!(route("next dev --port 3000", "preview", vec![]), "preview");
        assert_eq!(route("vite --host 0.0.0.0", "preview", vec![]), "deny");
        assert_eq!(
            route("kite run main.mjs --project", "none", vec![]),
            "script"
        );
        assert_eq!(
            route("kite run main.cjs --project", "internet", vec![]),
            "deny"
        );
        assert_eq!(
            route("kite run ../main.cjs --project", "none", vec![]),
            "deny"
        );
        assert_eq!(
            route("node app.js", "public", vec![]),
            if cfg!(windows) { "deny" } else { "process" }
        );
    }
    #[test]
    fn exact_plans_and_static_assets_only() {
        assert_eq!(
            preview_plan("kite preview dist --port 8100".into())
                .unwrap()
                .port,
            Some(8100)
        );
        for s in [
            "kite preview ..",
            "kite preview public; id",
            "kite preview build --port 80",
            "kite preview dist --port 8100 --host 0.0.0.0",
        ] {
            assert!(preview_plan(s.into()).is_none());
        }
        assert!(preview_mime("assets/app-12.js".into()).is_some());
        for s in [
            "../index.html",
            "%2e%2e/file.js",
            "a\\x.js",
            "app.js:other.js",
            "CON.html",
            "Lpt2.js",
            "package.json",
            "app.js.map",
            "node_modules/a.js",
            ".ssh/a.js",
            "a./a.js",
        ] {
            assert!(preview_mime(s.into()).is_none());
        }
    }
}

// Route decisions are independent of the user's approval mode. Never select
// a broader process when a restricted capability is unavailable.
#[napi]
pub fn sandbox_route(
    command: String,
    network: String,
    reads: Vec<String>,
    writes: Vec<String>,
) -> String {
    fn simple(name: &str, output: bool) -> bool {
        let Some((base, ext)) = name.split_once('.') else {
            return false;
        };
        let lower = base.to_lowercase();
        !base.is_empty()
            && name.len() <= 200
            && !base.starts_with('-')
            && base
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-'))
            && !matches!(
                lower.as_str(),
                "aux" | "prn" | "con" | "nul" | "credentials" | "secrets" | "secret"
            )
            && !((lower.starts_with("com") || lower.starts_with("lpt"))
                && lower.chars().count() == 4)
            && (matches!(ext, "md" | "txt" | "csv") || (!output && ext == "json"))
    }
    fn permitted(name: &str, output: bool) -> bool {
        if !output && let Some(rel) = name.strip_prefix(".kite-inputs/") {
            return rel.split_once('/').is_some_and(|(id, leaf)| {
                id.len() == 64
                    && id
                        .bytes()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                    && leaf.starts_with("input-")
                    && leaf.len() <= 200
                    && leaf
                        .chars()
                        .all(|c| c.is_alphanumeric() || "_. -".contains(c))
                    && matches!(
                        leaf.rsplit_once('.'),
                        Some((_, "md" | "txt" | "json" | "csv"))
                    )
            });
        }
        let path = std::path::Path::new(name);
        if !path.is_absolute() {
            return simple(name, output);
        }
        if name.starts_with(r"\\")
            || name.starts_with("//")
            || name.contains("..")
            || path.components().any(|part| match part {
                std::path::Component::Normal(p) => p.to_string_lossy().starts_with('.'),
                std::path::Component::CurDir | std::path::Component::ParentDir => true,
                _ => false,
            })
        {
            return false;
        }
        path.file_name()
            .and_then(|value| value.to_str())
            .is_some_and(|n| simple(n, output))
    }
    let route = if matches!(network.as_str(), "public" | "localhost")
        && ((command.starts_with("node ") && command[5..].contains(' '))
            || (command.starts_with("kite run ") && command.contains(" --fetch ")))
    {
        let python = command.starts_with("kite run ");
        let mut parts = command[if python { 9 } else { 5 }..].split(' ');
        let raw = parts.next().unwrap_or_default();
        let file = raw.strip_prefix("./").unwrap_or(raw);
        let valid = if python {
            parts.next() == Some("--fetch")
                && file
                    .strip_suffix(".py")
                    .is_some_and(|base| simple(&format!("{base}.txt"), false))
        } else {
            [".js", ".mjs", ".cjs"].iter().any(|ext| {
                file.strip_suffix(ext)
                    .is_some_and(|base| simple(&format!("{base}.txt"), false))
            })
        };
        let mut count = 0;
        let exact = parts.all(|url| {
            count += 1;
            url.len() <= 2048
                && url
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b":/.-_".contains(&b))
                && match network.as_str() {
                    "localhost" => {
                        count == 1
                            && (url.starts_with("http://localhost:")
                                || url.starts_with("http://127.0.0.1:"))
                    }
                    _ => count <= 4 && url.starts_with("https://"),
                }
        });
        if reads.is_empty() && writes.is_empty() && valid && exact && count > 0 {
            "script"
        } else {
            "deny"
        }
    } else if let Some((file, url)) = command
        .strip_prefix("kite run ")
        .and_then(|c| c.split_once(" --get "))
    {
        if reads.is_empty()
            && writes.is_empty()
            && file
                .strip_suffix(".cjs")
                .is_some_and(|base| simple(&format!("{base}.txt"), false))
            && ((network == "localhost"
                && (url.starts_with("http://127.0.0.1:") || url.starts_with("http://localhost:")))
                || (network == "public" && url.starts_with("https://")))
            && url
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b":/.-_".contains(&b))
        {
            "script"
        } else {
            "deny"
        }
    } else if command.starts_with("kite get ") {
        if reads.is_empty()
            && writes.is_empty()
            && ((network == "public" && command.starts_with("kite get https://"))
                || (network == "localhost"
                    && (command.starts_with("kite get http://127.0.0.1:")
                        || command.starts_with("kite get http://localhost:"))))
        {
            "get"
        } else {
            "deny"
        }
    } else if command.starts_with("kite run ") && command.ends_with(" --project") {
        let script = command
            .strip_prefix("kite run ")
            .and_then(|s| s.strip_suffix(" --project"))
            .unwrap_or_default();
        if network == "none"
            && reads.is_empty()
            && writes.is_empty()
            && [".js", ".mjs", ".cjs"].iter().any(|ext| {
                script
                    .strip_suffix(ext)
                    .is_some_and(|base| simple(&format!("{base}.txt"), false))
            })
        {
            "script"
        } else {
            "deny"
        }
    } else if network == "preview"
        && (command.starts_with("vite") || command.starts_with("next dev"))
    {
        let port = command
            .strip_prefix("vite")
            .or_else(|| command.strip_prefix("next dev"))
            .unwrap_or_default();
        if reads.is_empty()
            && writes.is_empty()
            && preview_plan(format!("kite preview dist{port}")).is_some()
        {
            "preview"
        } else {
            "deny"
        }
    } else if command.starts_with("kite run ")
        || (network == "none"
            && command.starts_with("node ")
            && (!reads.is_empty() || !writes.is_empty()))
    {
        let script = command
            .strip_prefix("kite run ")
            .or_else(|| command.strip_prefix("node "))
            .unwrap_or_default();
        if script
            .strip_suffix(".js")
            .or_else(|| script.strip_suffix(".cjs"))
            .or_else(|| {
                command
                    .starts_with("kite run ")
                    .then(|| script.strip_suffix(".py"))
                    .flatten()
            })
            .is_some_and(|base| simple(&format!("{base}.txt"), false))
            && network == "none"
            && reads.len() <= 8
            && writes.len() <= 1
            && reads.iter().all(|n| permitted(n, false))
            && writes
                .iter()
                .all(|n| permitted(n, true) && !reads.contains(n))
        {
            "script"
        } else {
            "deny"
        }
    } else if network == "preview"
        && [
            "npm run dev",
            "pnpm run dev",
            "bun run dev",
            "yarn run dev",
            "pnpm dev",
            "bun dev",
            "yarn dev",
        ]
        .iter()
        .any(|entry| {
            if command == *entry {
                return true;
            }
            let separator = if *entry == "npm run dev" {
                " -- --port "
            } else {
                " --port "
            };
            command
                .strip_prefix(entry)
                .and_then(|s| s.strip_prefix(separator))
                .is_some_and(|port| {
                    preview_plan(format!("kite preview dist --port {port}")).is_some()
                })
        })
    {
        if reads.is_empty() && writes.is_empty() {
            "preview"
        } else {
            "deny"
        }
    } else if network == "preview" && command.starts_with("node ") {
        let mut parts = command[5..].splitn(2, ' ');
        let script = parts.next().unwrap_or_default();
        let valid = script
            .strip_suffix(".js")
            .or_else(|| script.strip_suffix(".cjs"))
            .is_some_and(|base| simple(&format!("{base}.txt"), false));
        let port = parts.next().map(|p| format!(" {p}")).unwrap_or_default();
        if valid
            && reads.is_empty()
            && writes.is_empty()
            && preview_plan(format!("kite preview dist{port}")).is_some()
        {
            "preview"
        } else {
            "deny"
        }
    } else if network == "preview" {
        if reads.is_empty()
            && writes.is_empty()
            && preview_plan(
                command
                    .replacen("kite dev ", "kite preview ", 1)
                    .replacen(" --node", "", 1),
            )
            .is_some()
        {
            "preview"
        } else {
            "deny"
        }
    } else if !reads.is_empty() || writes.iter().any(|p| !p.starts_with('/')) {
        "deny"
    } else if cfg!(windows)
        && (!writes.is_empty() || matches!(network.as_str(), "public" | "localhost"))
    {
        "deny"
    } else if matches!(
        network.as_str(),
        "public" | "localhost" | "internet" | "none"
    ) {
        "process"
    } else {
        "deny"
    };
    route.into()
}
