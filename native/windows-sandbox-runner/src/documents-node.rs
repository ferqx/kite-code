use kite_windows_runner::sha256_reader;
use std::{env, fs::File, path::PathBuf, process::Command};

fn run() -> Result<i32, Box<dyn std::error::Error>> {
    let launcher = env::current_exe()?;
    let folder = launcher.parent().ok_or("documents_launcher_unavailable")?;
    let runtime =
        PathBuf::from(env::var_os("KITE_DOCUMENTS_NODE").ok_or("documents_node_unavailable")?);
    if !runtime.is_absolute()
        || runtime.file_name().and_then(|name| name.to_str()) != Some("electron.exe")
    {
        return Err("documents_node_unavailable".into());
    }

    let mut args = env::args_os().skip(1);
    if !args.next().is_some_and(|flag| flag == "--no-install") {
        return Err("documents_arguments_invalid".into());
    }
    let requested = PathBuf::from(args.next().ok_or("documents_arguments_invalid")?);
    let helper = folder.join("kite-documents.js");
    let validator = env::var_os("KITE_OFFICE_SKILLS_DIR")
        .map(PathBuf::from)
        .filter(|root| root.is_absolute())
        .map(|root| root.join("xlsx").join("verify-sum.ts"));
    let script = if requested == helper {
        helper
    } else if validator.as_ref() == Some(&requested) {
        folder.join("verify-sum.js")
    } else {
        return Err("documents_arguments_invalid".into());
    };

    // Only the document launcher needs Electron for ordinary Shell jobs.
    let expected = env::var("KITE_DOCUMENTS_NODE_SHA256")?;
    if sha256_reader(File::open(&runtime)?)? != expected {
        return Err("documents_node_changed".into());
    }
    let status = Command::new(runtime)
        .env_remove("KITE_DOCUMENTS_NODE_SHA256")
        .env_remove("NODE_PATH")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_COMPILE_CACHE")
        .env_remove("BUN_OPTIONS")
        .env("ELECTRON_RUN_AS_NODE", "1")
        .arg("--no-global-search-paths")
        .arg(script)
        .args(args)
        .status()?;
    Ok(status.code().unwrap_or(1))
}

fn main() {
    std::process::exit(run().unwrap_or_else(|error| {
        eprintln!("{error}");
        1
    }));
}
