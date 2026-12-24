#![cfg(all(windows, feature = "native-test"))]
use kite_process_sandbox::system_image::execute_private;
use kite_windows_runner::sha256_hex;
use std::{fs, path::PathBuf, sync::atomic::AtomicBool};

#[test]
#[ignore = "requires the runner's staged Git for Windows and IPC DLL"]
fn private_git_bash() {
    let root = PathBuf::from(std::env::var_os("RUNNER_TEMP").unwrap()).join("kite-test-bash");
    let shell = root.join(r"usr\bin\bash.exe");
    let digest = sha256_hex(&fs::read(root.join("manifest.json")).unwrap());
    let run = |source: &str| {
        let output = execute_private(
            shell.to_str().unwrap(),
            &digest,
            &[
                "--noprofile".into(),
                "--norc".into(),
                "-c".into(),
                source.into(),
            ],
            &[("输入 文本.txt".into(), b"hello".to_vec())],
            Some("result.txt"),
            true,
            &AtomicBool::new(false),
        )
        .unwrap();
        eprintln!(
            "Bash exit={} stdout={} stderr={}",
            output.code,
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        output
    };
    let test=run("printf '%s\\n' \"$BASH_VERSION\"; cat '输入 文本.txt' | tr a-z A-Z > result.txt && test -s result.txt");
    assert_eq!(test.code, 0);
    assert!(!test.stdout.is_empty());
    assert_eq!(test.output.as_deref(), Some(&b"HELLO"[..]));
    let failed = run("cp '输入 文本.txt' result.txt && exit 17");
    assert_eq!(failed.code, 17);
    assert!(failed.output.is_none());
}
