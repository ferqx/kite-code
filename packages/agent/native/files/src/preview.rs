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
