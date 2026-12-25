//! Literal Bash file operations for the offline private operand directory.
//! The host passes a tree, never source to reparse or a program to spawn.
use serde::Deserialize;
use std::{
    fs::{File, OpenOptions},
    io::{self, Read, Write},
};

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Expression {
    Command {
        argv: Vec<String>,
    },
    Pair {
        operator: String,
        left: Box<Expression>,
        right: Box<Expression>,
    },
}

const LIMIT: usize = 8 * 1024 * 1024;
fn invalid() -> io::Error {
    io::ErrorKind::InvalidInput.into()
}
fn leaf(s: &str) -> io::Result<&str> {
    if s.is_empty()
        || s.starts_with(['.', '-'])
        || s.ends_with(['.', ' '])
        || !s.chars().all(|c| c.is_alphanumeric() || "_. -".contains(c))
    {
        return Err(invalid());
    }
    Ok(s)
}
fn read(name: &str) -> io::Result<Vec<u8>> {
    let mut data = Vec::new();
    File::open(leaf(name)?)?
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut data)?;
    if data.len() > LIMIT {
        return Err(invalid());
    }
    Ok(data)
}

impl Expression {
    fn evaluate(&self, input: &[u8], out: &mut dyn Write) -> io::Result<i32> {
        match self {
            Expression::Pair {
                operator,
                left,
                right,
            } => {
                if operator == "|" {
                    let mut bytes = Vec::new();
                    left.evaluate(input, &mut bytes)?;
                    return right.evaluate(&bytes, out);
                }
                let code = left.evaluate(input, out)?;
                match operator.as_str() {
                    "&&" if code != 0 => Ok(code),
                    "||" if code == 0 => Ok(0),
                    "&&" | "||" | ";" => right.evaluate(input, out),
                    _ => Err(invalid()),
                }
            }
            Expression::Command { argv } => {
                let words = argv.iter().map(String::as_str).collect::<Vec<_>>();
                match words.as_slice() {
                    ["true"] => Ok(0),
                    ["false"] => Ok(1),
                    ["cat"] => out.write_all(input).map(|_| 0),
                    ["cat", src] => match read(src) {
                        Ok(bytes) => out.write_all(&bytes).map(|_| 0),
                        Err(_) => Ok(1),
                    },
                    ["cp", src, dst] => {
                        let Ok(bytes) = read(src) else { return Ok(1) };
                        let Ok(mut f) = OpenOptions::new()
                            .write(true)
                            .create_new(true)
                            .open(leaf(dst)?)
                        else {
                            return Ok(1);
                        };
                        f.write_all(&bytes)?;
                        Ok(0)
                    }
                    ["cmp", "-s", a, b] => {
                        let Ok(right) = read(b) else { return Ok(2) };
                        let same = if *a == "-" {
                            input == right
                        } else {
                            let Ok(left) = read(a) else { return Ok(2) };
                            left == right
                        };
                        Ok(i32::from(!same))
                    }
                    _ => Err(invalid()),
                }
            }
        }
    }
}

pub fn run(tree: &str) -> io::Result<i32> {
    if tree.len() > 7500 {
        return Err(invalid());
    }
    let expression: Expression = serde_json::from_str(tree).map_err(|_| invalid())?;
    expression.evaluate(&[], &mut io::stdout().lock())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn branches_and_pipe() {
        assert_eq!(
            run(r#"{"operator":"&&","left":{"argv":["false"]},"right":{"argv":["invalid"]}}"#)
                .unwrap(),
            1
        );
        assert_eq!(
            run(r#"{"operator":"||","left":{"argv":["false"]},"right":{"argv":["true"]}}"#)
                .unwrap(),
            0
        );
        assert_eq!(
            run(r#"{"operator":"|","left":{"argv":["false"]},"right":{"argv":["cat"]}}"#).unwrap(),
            0
        );
        assert!(run(r#"{"argv":["unknown"]}"#).is_err());
        assert!(leaf("../other").is_err());
    }
}
