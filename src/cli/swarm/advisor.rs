//! Claude Code's advisor on by default: `hivey migrate` (install and every update) sets
//! `"advisorModel": "fable"` in `~/.claude/settings.json`, once per computer.
//!
//! - A value already there (any model) is left alone.
//! - Once set, `~/.hivey/advisor.json` records it, so a user who removes the key (to turn the
//!   advisor off) keeps it off: later updates never add it back.
//! - The file is edited in place: the user's other settings, order and formatting are kept.

use std::io;
use std::path::{Path, PathBuf};

use jsonc_parser::cst::CstRootNode;
use jsonc_parser::{json, ParseOptions};

/// The model hivey turns the advisor on with.
const DEFAULT_MODEL: &str = "fable";

/// Records that the default was applied on this computer.
fn marker_path(home: &Path) -> PathBuf {
    home.join(".hivey").join("advisor.json")
}

/// Sets the advisor default the first time; what changed, for the report.
pub(super) fn apply(home: &Path, dry: bool) -> io::Result<Vec<String>> {
    let claude = home.join(".claude");
    let marker = marker_path(home);
    if !claude.is_dir() || marker.exists() {
        return Ok(Vec::new());
    }
    let settings = claude.join("settings.json");
    let original = std::fs::read_to_string(&settings).unwrap_or_default();
    let updated = with_default(&original)?;
    let mut report = Vec::new();
    if updated != original {
        report.push(format!(
            "    updated  {} (advisorModel: {DEFAULT_MODEL})",
            super::skill::show(&settings)
        ));
    }
    if !dry {
        if updated != original {
            std::fs::write(&settings, &updated)?;
        }
        if let Some(parent) = marker.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(
            &marker,
            format!("{{\"applied\": true, \"model\": \"{DEFAULT_MODEL}\"}}\n"),
        )?;
    }
    Ok(report)
}

/// `settings.json` with `advisorModel` set when it has none; unchanged otherwise.
fn with_default(content: &str) -> io::Result<String> {
    let base = if content.trim().is_empty() {
        "{}\n"
    } else {
        content
    };
    let root = CstRootNode::parse(base, &ParseOptions::default())
        .map_err(|err| io::Error::other(format!("cannot read ~/.claude/settings.json: {err}")))?;
    let object = root.object_value_or_set();
    if object.get("advisorModel").is_some() {
        return Ok(content.to_string());
    }
    object.append("advisorModel", json!(DEFAULT_MODEL));
    let mut text = root.to_string();
    if !text.ends_with('\n') {
        text.push('\n');
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    use serde_json::Value;

    fn value(text: &str) -> Value {
        serde_json::from_str(text).expect("valid json")
    }

    #[test]
    fn adds_the_advisor_and_keeps_the_rest() {
        let before = "{\n  \"model\": \"opus\",\n  \"env\": { \"A\": \"1\" }\n}\n";
        let after = with_default(before).expect("updated");
        let settings = value(&after);
        assert_eq!(settings["advisorModel"], "fable");
        assert_eq!(settings["model"], "opus");
        assert_eq!(settings["env"]["A"], "1");
        assert!(after.starts_with("{\n  \"model\": \"opus\",\n  \"env\": { \"A\": \"1\" }"));
    }

    #[test]
    fn an_existing_choice_is_left_byte_exact() {
        let before = "{\n  \"advisorModel\": \"opus\"\n}\n";
        assert_eq!(with_default(before).expect("same"), before);
    }

    #[test]
    fn starts_from_no_settings() {
        assert_eq!(
            value(&with_default("").expect("new"))["advisorModel"],
            "fable"
        );
    }

    fn temp_home(name: &str) -> PathBuf {
        let home =
            std::env::temp_dir().join(format!("hivey-advisor-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        home
    }

    #[test]
    fn applies_once_and_never_adds_it_back() {
        let home = temp_home("once");
        let settings = home.join(".claude/settings.json");
        std::fs::create_dir_all(home.join(".claude")).expect("dir");
        std::fs::write(&settings, "{\"model\": \"opus\"}\n").expect("write");

        assert!(apply(&home, true).expect("dry").len() == 1);
        assert_eq!(
            std::fs::read_to_string(&settings).expect("read"),
            "{\"model\": \"opus\"}\n"
        );
        assert!(!marker_path(&home).exists());

        assert_eq!(apply(&home, false).expect("apply").len(), 1);
        let text = std::fs::read_to_string(&settings).expect("read");
        assert_eq!(value(&text)["advisorModel"], "fable");

        // The user turns it off: the next update leaves it off.
        std::fs::write(&settings, "{\"model\": \"opus\"}\n").expect("write");
        assert!(apply(&home, false).expect("again").is_empty());
        assert!(
            value(&std::fs::read_to_string(&settings).expect("read"))["advisorModel"].is_null()
        );
    }

    #[test]
    fn nothing_without_claude_code() {
        let home = temp_home("none");
        assert!(apply(&home, false).expect("none").is_empty());
        assert!(!marker_path(&home).exists());
    }
}
