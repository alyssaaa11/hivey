//! `hivey app`: open the hivey desktop app (`~/Applications/hivey.app`, macOS). When it isn't installed
//! yet, build it first with `scripts/build-app.sh` from the hivey repo (`hivey update` keeps it current).

const HELP: &str = "\
usage: hivey app      open the hivey desktop app (~/Applications/hivey.app): chats, agents, tasks,
                      dashboards and self-improve in one window; built the first time if needed";

pub(in crate::cli) fn run(args: &[String]) -> std::io::Result<i32> {
    if args
        .iter()
        .any(|arg| matches!(arg.as_str(), "-h" | "--help" | "help"))
    {
        println!("{HELP}");
        return Ok(0);
    }
    if !cfg!(target_os = "macos") {
        eprintln!("hivey app: the desktop app is macOS only for now");
        return Ok(1);
    }
    let Some(home) = std::env::var_os("HOME") else {
        eprintln!("hivey app: no HOME");
        return Ok(1);
    };
    let app = std::path::Path::new(&home).join("Applications/hivey.app");
    if !app.is_dir() {
        let script = crate::hivey::repo().join("scripts").join("build-app.sh");
        eprintln!("hivey app: not installed yet; building it (a minute or two)…");
        let built = std::process::Command::new("bash").arg(&script).status();
        if !matches!(built, Ok(status) if status.success()) || !app.is_dir() {
            eprintln!(
                "hivey app: could not build it; run: bash {}",
                script.display()
            );
            return Ok(1);
        }
    }
    match std::process::Command::new("open").arg(&app).status() {
        Ok(status) => Ok(status.code().unwrap_or(1)),
        Err(err) => {
            eprintln!("hivey app: cannot open {}: {err}", app.display());
            Ok(1)
        }
    }
}
