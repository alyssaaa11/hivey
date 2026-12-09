//! hivey's Claude Code rules: `hivey migrate` (install and every update) writes each file of
//! `src/cli/swarm/rules/` to `~/.claude/rules/`, which Claude Code loads in every session, so every agent and
//! chat follows them.
//!
//! - A rule hivey wrote (its first line is the `<!-- hivey rule:` marker) is kept current.
//! - A file whose marker line was deleted belongs to the user and is left alone.

use std::io;
use std::path::Path;

/// (file name, content) of each rule hivey installs.
const RULES: &[(&str, &str)] = &[
    (
        "hivey-rich-chat.md",
        include_str!("rules/hivey-rich-chat.md"),
    ),
    (
        "hivey-communication.md",
        include_str!("rules/hivey-communication.md"),
    ),
    (
        "hivey-batch-try-three.md",
        include_str!("rules/hivey-batch-try-three.md"),
    ),
    (
        "hivey-show-where-result-is.md",
        include_str!("rules/hivey-show-where-result-is.md"),
    ),
];

const MARKER: &str = "<!-- hivey rule:";

/// Writes or refreshes hivey's rules; what changed, for the report.
pub(super) fn apply(home: &Path, dry: bool) -> io::Result<Vec<String>> {
    let claude = home.join(".claude");
    if !claude.is_dir() {
        return Ok(Vec::new());
    }
    let dir = claude.join("rules");
    let mut report = Vec::new();
    for (name, content) in RULES {
        let path = dir.join(name);
        let action = match std::fs::read_to_string(&path) {
            Ok(old) if old == *content => continue,
            Ok(old) if !old.starts_with(MARKER) => continue, // the user's own version
            Ok(_) => "updated",
            Err(_) => "added",
        };
        report.push(format!("    {action}  {}", super::skill::show(&path)));
        if !dry {
            std::fs::create_dir_all(&dir)?;
            std::fs::write(&path, content)?;
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_refreshes_and_keeps_the_users_own() {
        let root = std::env::temp_dir().join(format!("hivey-rules-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join(".claude")).expect("mkdir");
        let home = Home(root.clone());
        let path = root.join(".claude/rules/hivey-rich-chat.md");
        assert_eq!(apply(home.path(), false).expect("apply").len(), RULES.len());
        assert_eq!(std::fs::read_to_string(&path).expect("read"), RULES[0].1);
        assert!(apply(home.path(), false).expect("apply").is_empty());
        std::fs::write(&path, format!("{MARKER} old -->\nold")).expect("write");
        assert_eq!(apply(home.path(), false).expect("apply").len(), 1);
        std::fs::write(&path, "my own rule").expect("write");
        assert!(apply(home.path(), false).expect("apply").is_empty());
        assert_eq!(std::fs::read_to_string(&path).expect("read"), "my own rule");
        let _ = std::fs::remove_dir_all(&root);
    }

    struct Home(std::path::PathBuf);
    impl Home {
        fn path(&self) -> &Path {
            &self.0
        }
    }
}
