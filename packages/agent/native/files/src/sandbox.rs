// Closed language: the result is the whole effect, never a command to evaluate.
use napi_derive::napi;

#[napi(object)]
#[derive(Debug, PartialEq)]
pub struct TextCreation {
    pub path: String,
    pub content: String,
}

fn literal(value: &str) -> Option<&str> {
    let value = value.strip_prefix('\'')?.strip_suffix('\'')?;
    (!value.contains(['\'', '\r', '\n'])).then_some(value)
}

fn bash(command: &str) -> Option<(&str, String)> {
    if let Some(rest) = command.strip_prefix("cat <<'") {
        let (header, body) = rest.split_once('\n')?;
        let (tag, path) = header.split_once("' > ")?;
        if tag.is_empty()
            || tag.len() > 64
            || !tag.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
        {
            return None;
        }
        let content = body.strip_suffix('\n').unwrap_or(body).strip_suffix(tag)?;
        if !content.ends_with('\n') || content.split('\n').any(|line| line == tag) {
            return None;
        }
        return Some((path, content.to_owned()));
    }
    let (program, path) = command.rsplit_once(" > ")?;
    let content = if let Some(arg) = program.strip_prefix("echo ") {
        let text = if arg.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') && !arg.is_empty()
        {
            arg
        } else {
            literal(arg)?
        };
        if text.starts_with('-') || text.contains('\\') {
            return None;
        }
        format!("{text}\n")
    } else if let Some(arg) = program.strip_prefix("printf '%s\\n' ") {
        format!("{}\n", literal(arg)?)
    } else {
        let fmt = literal(program.strip_prefix("printf ")?)?;
        if fmt.contains('%') || fmt.starts_with('-') || fmt.replace("\\n", "").contains('\\') {
            return None;
        }
        fmt.replace("\\n", "\n")
    };
    Some((path, content))
}

fn powershell(command: &str, major: u32) -> Option<(&str, String)> {
    let args = command.strip_prefix("Set-Content ")?;
    let args = args
        .strip_prefix("-LiteralPath ")
        .or_else(|| args.strip_prefix("-Path "))
        .unwrap_or(args);
    let (target, value) = args.split_once(" -Value ")?;
    let path = if target.starts_with('\'') {
        literal(target)?
    } else {
        target
    };
    let (value, newline) = value
        .strip_suffix(" -NoNewline")
        .map_or((value, "\r\n"), |v| (v, ""));
    let (value, encoding) = value
        .rsplit_once(" -Encoding ")
        .unwrap_or((value, "default"));
    let value = literal(value)?;
    if value.contains(['‘', '’', '‚', '‛']) {
        return None;
    }
    let bom = match (encoding.to_ascii_lowercase().as_str(), major) {
        ("ascii", _) | ("default", 5) if value.is_ascii() => "",
        ("default", 7) => "",
        ("utf8", 5) => "\u{feff}",
        ("utf8" | "utf8nobom", 7) => "",
        _ => return None,
    };
    Some((path, format!("{bom}{value}{newline}")))
}

#[napi]
pub fn sandbox_text(command: String, power_shell: bool, major: u32) -> Option<TextCreation> {
    if command.len() > 262144 || command.contains(['\0', '\r']) {
        return None;
    }
    let (path, content) = if power_shell {
        powershell(&command, major)?
    } else {
        bash(&command)?
    };
    let (name, ext) = path.split_once('.')?;
    if !matches!(ext, "txt" | "md" | "csv")
        || name.is_empty()
        || name.starts_with('-')
        || path.len() > 200
        || !name
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-'))
    {
        return None;
    }
    let upper = name.to_ascii_uppercase();
    if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || upper.starts_with("COM") && upper.chars().count() == 4
        || upper.starts_with("LPT") && upper.chars().count() == 4
    {
        return None;
    }
    Some(TextCreation {
        path: path.to_owned(),
        content,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn powershell_closed_creation() {
        let text = "Set-Content -Path note.md -Value '完成' -NoNewline";
        assert_eq!(sandbox_text(text.into(), true, 7).unwrap().content, "完成");
        assert!(sandbox_text(text.into(), true, 5).is_none());
        assert_eq!(
            sandbox_text("Set-Content note.md -Value 'hello'".into(), true, 5)
                .unwrap()
                .content,
            "hello\r\n"
        );
        for bad in [
            "Set-Content -Path *.txt -Value 'bad'",
            "Set-Content -Path ../a.md -Value 'bad'",
            "Set-Content -Path file.md -Value 'x'; echo 'bad'",
            "Set-Content -Path a.md -Value $env:USER",
        ] {
            assert!(sandbox_text(bad.into(), true, 7).is_none());
        }
    }
    #[test]
    fn closed_text() {
        let chinese = "Set-Content -LiteralPath '报告.md' -Value '完成' -Encoding UTF8";
        assert_eq!(
            sandbox_text(chinese.into(), true, 5).unwrap().content,
            "\u{feff}完成\r\n"
        );
        assert_eq!(
            sandbox_text(chinese.into(), true, 7).unwrap().content,
            "完成\r\n"
        );
        assert!(sandbox_text(chinese.into(), true, 0).is_none());
        for cmd in [
            "echo hello > out.md",
            "printf 'hello\\n' > out.md",
            "cat <<'END' > out.md\nhello\nEND",
        ] {
            assert_eq!(
                sandbox_text(cmd.into(), false, 0).unwrap().content,
                "hello\n"
            );
        }
        assert_eq!(
            sandbox_text(
                "Set-Content -LiteralPath 'out.txt' -Value 'hello' -Encoding ASCII".into(),
                true,
                7
            )
            .unwrap()
            .content,
            "hello\r\n"
        );
        for cmd in [
            "echo hi > ../a.md",
            "echo hi > NUL.txt",
            "echo hi > LPT¹.txt",
            "echo hi > f.txt:alt",
            "echo hi > .env",
            "echo $(id) > a.md",
            "echo hi >> a.md",
            "cat <<'EOF' > a.md\nEOF\nid\nEOF",
            "printf '%s' > a.md",
            "echo hi > a.md; id",
        ] {
            assert!(sandbox_text(cmd.into(), false, 0).is_none());
        }
    }
}
