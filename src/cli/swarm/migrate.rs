//! `hivey migrate`: brings what an older hivey left on this machine up to the current
//! conventions. Run by `install.sh`, and by the user after `hivey update`; safe to run any
//! number of times.
//!
//! - the hivey skill and the `hivey-*` skills next to it (`hivey skill install`);
//! - the skylls and envsave skills, for installs older than `install.sh` adding them;
//! - plugins, old copies the `hivey-*` skills replaced, the hivey agent's brief and hooks.

use std::path::{Path, PathBuf};

const USAGE: &str = "usage: hivey migrate [--dry-run]
  bring an older hivey install up to date (run it after hivey update; safe to run again):
  - the hivey skill and the hivey-* skills next to it (hivey-wiki-ingest, …)
  - the skylls and envsave skills when those tools are installed but their skill is not (also
    linked into ~/.agents/skills for Codex)
  - old copies (wiki-ingest, …, agents-create-wiki, agy, grok, swarm, agent-creator) that hivey-* ones
    replaced, the hivey-wiki-* commands the wiki skills replaced and hivey skills in Codex's old
    ~/.codex/skills (now ~/.agents/skills): moved to ~/.hivey/old/, never deleted
  - the hivey agent's brief (~/.hivey/agent/CLAUDE.md): the sections hivey marks are brought up
    to date, the rest is left alone; the old brief is kept in ~/.hivey/old/
  - Claude Code's advisor on by default: \"advisorModel\": \"fable\" in ~/.claude/settings.json,
    once per computer (a value already there is kept; remove the key to turn it off for good)
  --dry-run   only show what would change";

pub(crate) fn run(args: &[String]) -> std::io::Result<i32> {
    let mut dry = false;
    for arg in args {
        match arg.as_str() {
            "--dry-run" | "-n" => dry = true,
            "-h" | "--help" | "help" => {
                println!("{USAGE}");
                return Ok(0);
            }
            other => {
                eprintln!("unknown option {other:?}\n{USAGE}");
                return Ok(2);
            }
        }
    }
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
        eprintln!("hivey migrate: HOME is not set");
        return Ok(1);
    };
    if !dry {
        for (label, dir) in super::skill::default_targets(&home) {
            println!(
                "hivey skill for {label}: {}",
                super::skill::install_into(&dir)?
            );
        }
    }
    leftovers(&home, dry)?;
    Ok(0)
}

/// Plugins, old copies, the brief and hooks: the part of `hivey migrate` after the skills are installed. Also
/// run by `hivey skill install`, which update scripts of older versions call with the new
/// binary: so the first update from an older version migrates too.
pub(super) fn leftovers(home: &Path, dry: bool) -> std::io::Result<()> {
    // Plugins first: an old plugin is unlinked before the skill folder it lives in moves.
    for line in update_plugins(&crate::hivey::repo(), dry) {
        println!("{line}");
    }
    for line in retire_old_copies(home, dry)? {
        println!("{line}");
    }
    for line in update_home_brief(home, dry)? {
        println!("{line}");
    }
    for line in tool_skills(home, dry) {
        println!("{line}");
    }
    // hivey's Claude Code hooks (safety switch, spoken summaries), replacing older ones.
    for line in super::safety::apply(home, dry)? {
        println!("{line}");
    }
    // hivey's Claude Code rules (~/.claude/rules/hivey-*.md), loaded by every agent and chat.
    for line in super::rules::apply(home, dry)? {
        println!("{line}");
    }
    // Claude Code's advisor on by default (advisorModel: fable), once per computer.
    for line in super::advisor::apply(home, dry)? {
        println!("{line}");
    }
    Ok(())
}

/// Copies older versions installed (or that hivey's skills needed) under names that are now
/// `hivey-*`: (path under HOME, the `name:` its frontmatter must have, what replaced it). Only a
/// file or folder with that name is touched, so someone's own `wiki-ingest` stays.
const OLD_COPIES: &[(&str, &str, &str)] = &[
    (
        ".claude/commands/create-wiki.md",
        "create-wiki",
        "the hivey-create-wiki skill",
    ),
    (
        ".claude/commands/wiki-ingest.md",
        "wiki-ingest",
        "/hivey-wiki-ingest",
    ),
    (
        ".claude/commands/wiki-lint.md",
        "wiki-lint",
        "/hivey-wiki-lint",
    ),
    (
        ".claude/commands/wiki-list.md",
        "wiki-list",
        "/hivey-wiki-list",
    ),
    (
        ".claude/commands/wiki-log.md",
        "wiki-log",
        "/hivey-wiki-log",
    ),
    (
        ".claude/commands/wiki-query.md",
        "wiki-query",
        "/hivey-wiki-query",
    ),
    (
        ".claude/skills/agents-create-wiki",
        "agents-create-wiki",
        "the hivey-create-wiki skill",
    ),
    (
        ".codex/skills/agents-create-wiki",
        "agents-create-wiki",
        "the hivey-create-wiki skill",
    ),
    (
        ".claude/skills/swarm",
        "swarm",
        "the hivey-swarm-creator skill",
    ),
    (
        ".codex/skills/swarm",
        "swarm",
        "the hivey-swarm-creator skill",
    ),
    (
        ".claude/skills/agent-creator",
        "agent-creator",
        "the hivey-agent-creator skill",
    ),
    (
        ".codex/skills/agent-creator",
        "agent-creator",
        "the hivey-agent-creator skill",
    ),
    (".claude/skills/agy", "agy", "the hivey-agy skill"),
    (".codex/skills/agy", "agy", "the hivey-agy skill"),
    (".claude/skills/grok", "grok", "the hivey-grok skill"),
    (".codex/skills/grok", "grok", "the hivey-grok skill"),
];

/// What hivey itself installed where it no longer does: (old path, the `name:` it must have, the
/// replacement), all under HOME. The `hivey-*` Claude Code commands are skills now (so Codex has
/// them too) and Codex reads user skills from ~/.agents/skills, no longer ~/.codex/skills.
fn replaced_installs() -> Vec<(String, String, String)> {
    let mut list = Vec::new();
    for name in super::skill::skill_names() {
        list.push((
            format!(".claude/commands/{name}.md"),
            name.to_string(),
            format!(".claude/skills/{name}"),
        ));
        list.push((
            format!(".codex/skills/{name}"),
            name.to_string(),
            format!("{}/{name}", super::skill::CODEX_SKILLS),
        ));
    }
    list
}

/// Where retired copies go: moved, never deleted, so nothing is lost.
const OLD_COPIES_DIR: &str = ".hivey/old";

/// Moves the old copies in `OLD_COPIES` into ~/.hivey/old/ (same relative path), and those in
/// `replaced_installs` once their replacement is installed (and isn't a link back to them).
fn retire_old_copies(home: &Path, dry: bool) -> std::io::Result<Vec<String>> {
    let mut report = Vec::new();
    let mut copies: Vec<(String, String, String)> = OLD_COPIES
        .iter()
        .map(|(rel, name, by)| (rel.to_string(), name.to_string(), by.to_string()))
        .collect();
    for (rel, name, new) in replaced_installs() {
        let new = home.join(new);
        let installed = new.join("SKILL.md").is_file();
        let links_back = match (new.canonicalize(), home.join(&rel).canonicalize()) {
            (Ok(new), Ok(old)) => new.starts_with(old),
            _ => false,
        };
        if installed && !links_back {
            let shown = new.strip_prefix(home).unwrap_or(&new).display().to_string();
            copies.push((rel, name, format!("~/{shown}")));
        }
    }
    for (rel, name, replaced_by) in &copies {
        let path = home.join(rel);
        if std::fs::symlink_metadata(&path).is_err() {
            continue;
        }
        let file = if path.is_dir() {
            path.join("SKILL.md")
        } else {
            path.clone()
        };
        let text = std::fs::read_to_string(&file).unwrap_or_default();
        if !text.starts_with(&format!("---\nname: {name}\n")) {
            continue;
        }
        let mut dest = home.join(OLD_COPIES_DIR).join(rel);
        let mut n = 1;
        while std::fs::symlink_metadata(&dest).is_ok() {
            n += 1;
            dest = home.join(OLD_COPIES_DIR).join(format!("{rel}.{n}"));
        }
        report.push(format!(
            "old copy ~/{rel} → ~/{} (now {replaced_by})",
            dest.strip_prefix(home).unwrap_or(&dest).display()
        ));
        if !dry {
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::rename(&path, &dest)?;
        }
    }
    Ok(report)
}

/// Plugins older versions (or skills hivey replaced) linked, and the bundled one taking over.
const REPLACED_PLUGINS: &[(&str, &str)] = &[
    ("swarm.creator", "hivey.swarm-creator"),
    ("agent.creator", "hivey.agent-creator"),
    ("swarm.watcher", "hivey.swarm-watcher"),
];

/// Plugins: unlinks the ones a bundled plugin replaced (and points a creator chosen in
/// `swarm-setup.json` at its replacement), then links bundled plugins (the repo's `plugins/`)
/// that aren't linked yet, so `hivey update` brings new ones too. Linking talks to a hivey
/// server; without one, that part is reported and skipped (the next update does it).
fn update_plugins(repo: &Path, dry: bool) -> Vec<String> {
    let mut report = Vec::new();
    let Some(config_dir) = crate::config::config_path().parent().map(Path::to_path_buf) else {
        return report;
    };
    let registry = std::fs::read_to_string(config_dir.join("plugins.json")).unwrap_or_default();
    let linked: Vec<String> = serde_json::from_str::<Vec<serde_json::Value>>(&registry)
        .unwrap_or_default()
        .iter()
        .filter_map(|plugin| plugin["plugin_id"].as_str().map(str::to_string))
        .collect();
    let hivey = |args: &[&str]| -> bool {
        std::env::current_exe()
            .ok()
            .and_then(|exe| std::process::Command::new(exe).args(args).output().ok())
            .is_some_and(|out| out.status.success())
    };
    for (old, new) in REPLACED_PLUGINS {
        if !linked.iter().any(|id| id == old) {
            continue;
        }
        let done = dry || hivey(&["plugin", "unlink", old]);
        report.push(if done {
            format!("old plugin {old} unlinked (now {new})")
        } else {
            format!("old plugin {old}: could not unlink (start hivey, then hivey migrate)")
        });
    }
    // A creator the user chose that a bundled one replaced: choose the replacement.
    let setup = config_dir.join("swarm-setup.json");
    if let Ok(text) = std::fs::read_to_string(&setup) {
        let mut updated = text.clone();
        for (old, new) in REPLACED_PLUGINS {
            updated = updated.replace(&format!("\"{old}\""), &format!("\"{new}\""));
        }
        if updated != text {
            report.push(format!(
                "{}: chosen creators now hivey's",
                super::skill::show(&setup)
            ));
            if !dry {
                let _ = std::fs::write(&setup, updated);
            }
        }
    }
    let manifests = std::fs::read_dir(repo.join("plugins"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path().join("herdr-plugin.toml"))
        .filter(|manifest| manifest.is_file());
    for manifest in manifests {
        let text = std::fs::read_to_string(&manifest).unwrap_or_default();
        let Some(id) = text
            .lines()
            .find_map(|line| line.trim().strip_prefix("id = \""))
            .and_then(|rest| rest.strip_suffix('"'))
        else {
            continue;
        };
        if linked.iter().any(|linked| linked == id) {
            continue;
        }
        let dir = manifest.parent().unwrap_or(repo).display().to_string();
        let done = dry || hivey(&["plugin", "link", &dir]);
        report.push(if done {
            format!("plugin {id}: linked")
        } else {
            format!("plugin {id}: could not link (start hivey, then: hivey plugin link {dir})")
        });
    }
    report
}

/// The tools `install.sh` installs with their skill: (program, skill, command installing the
/// skill for Claude Code). Older installs have the tool without its skill.
const TOOL_SKILLS: &[(&str, &str, &[&str])] = &[
    ("skylls", "skylls", &["agent-skill", "-g", "-a", "all"]),
    (
        "envsave",
        "envsave",
        &["install-skill", "--agent", "claude", "--global"],
    ),
];

/// Installs the skill of each `TOOL_SKILLS` tool found on PATH whose skill is missing, then
/// links each one Claude Code has into ~/.agents/skills so Codex has it too (envsave only
/// installs for Claude). A tool that isn't installed gets a hint, nothing else.
fn tool_skills(home: &Path, dry: bool) -> Vec<String> {
    let mut lines = Vec::new();
    for (program, skill, args) in TOOL_SKILLS {
        let claude = home.join(".claude/skills").join(skill);
        if !claude.join("SKILL.md").is_file() {
            if !on_path(program) {
                lines.push(format!(
                    "{skill} skill: not installed and no {program} on PATH (rerun install.sh)"
                ));
                continue;
            }
            if dry {
                lines.push(format!(
                    "{skill} skill: would install ({program} {})",
                    args.join(" ")
                ));
                continue;
            }
            let ok = std::process::Command::new(program)
                .args(*args)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .is_ok_and(|status| status.success());
            if ok && claude.join("SKILL.md").is_file() {
                lines.push(format!(
                    "{skill} skill: installed in ~/.claude/skills/{skill}"
                ));
            } else {
                lines.push(format!(
                    "{skill} skill: could not install (try: {program} {})",
                    args.join(" ")
                ));
                continue;
            }
        }
        if let Some(line) = link_for_codex(home, skill, dry) {
            lines.push(line);
        }
    }
    lines
}

/// ~/.agents/skills/<skill> → ~/.claude/skills/<skill> when Codex's folder lacks it.
fn link_for_codex(home: &Path, skill: &str, dry: bool) -> Option<String> {
    let claude = home.join(".claude/skills").join(skill);
    let codex_dir = home.join(super::skill::CODEX_SKILLS);
    let codex = codex_dir.join(skill);
    if !claude.join("SKILL.md").is_file() || std::fs::symlink_metadata(&codex).is_ok() {
        return None;
    }
    if !dry {
        std::fs::create_dir_all(&codex_dir).ok()?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(&claude, &codex).ok()?;
        #[cfg(not(unix))]
        return None;
    }
    Some(format!(
        "{skill} skill: {} ~/{}/{skill} for Codex",
        if dry { "would link" } else { "linked" },
        super::skill::CODEX_SKILLS
    ))
}

fn on_path(program: &str) -> bool {
    std::env::var_os("PATH")
        .is_some_and(|path| std::env::split_paths(&path).any(|dir| dir.join(program).is_file()))
}

/// The hivey agent's brief is written once and then belongs to the user, except for the
/// sections hivey marks in its template (`<!-- hivey section: <id> -->` …
/// `<!-- /hivey section: <id> -->`): updates rewrite those to the template's text. A brief from
/// before a section was marked has it unmarked under the same `## ` heading; that part is
/// replaced by the marked one. Sections it lacks are added (before `## Notes` when it has one).
/// Everything else is left alone, and the brief is copied to ~/.hivey/old/ before any change.
fn update_home_brief(home: &Path, dry: bool) -> std::io::Result<Vec<String>> {
    let path = home.join(".hivey/agent/CLAUDE.md");
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Ok(Vec::new());
    };
    let (updated, changes) = sync_sections(&text, super::home::BRIEF);
    if changes.is_empty() {
        return Ok(Vec::new());
    }
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let backup = format!("{OLD_COPIES_DIR}/agent-CLAUDE.md.{secs}");
    if !dry {
        std::fs::create_dir_all(home.join(OLD_COPIES_DIR))?;
        std::fs::write(home.join(&backup), &text)?;
        std::fs::write(&path, updated)?;
    }
    let mut lines: Vec<String> = changes
        .iter()
        .map(|change| format!("hivey agent brief ~/.hivey/agent/CLAUDE.md: {change}"))
        .collect();
    lines.push(format!(
        "hivey agent brief: {} ~/{backup}",
        if dry {
            "would keep the old one in"
        } else {
            "old one kept in"
        }
    ));
    Ok(lines)
}

/// The marked sections of `template`: (id, full text from start marker to end marker).
fn template_sections(template: &str) -> Vec<(String, String)> {
    let mut sections = Vec::new();
    let mut rest = template;
    while let Some(i) = rest.find(SECTION_START) {
        let after = &rest[i + SECTION_START.len()..];
        let Some(id_len) = after.find(" -->") else {
            break;
        };
        let id = after[..id_len].to_string();
        let end_marker = format!("<!-- /hivey section: {id} -->");
        let Some(end) = rest[i..].find(&end_marker) else {
            break;
        };
        let stop = i + end + end_marker.len();
        sections.push((id, rest[i..stop].to_string()));
        rest = &rest[stop..];
    }
    sections
}

const SECTION_START: &str = "<!-- hivey section: ";

/// `brief` with every marked section of `template` brought to the template's text; what
/// changed ("updated section <id>", "added section <id>").
fn sync_sections(brief: &str, template: &str) -> (String, Vec<String>) {
    let mut out = brief.to_string();
    let mut changes = Vec::new();
    for (id, section) in template_sections(template) {
        let start_marker = format!("{SECTION_START}{id} -->");
        let end_marker = format!("<!-- /hivey section: {id} -->");
        if let Some(at) = out.find(&start_marker) {
            // Marked: rewrite it when it differs (a brief without its end marker is left alone).
            let Some(end) = out[at..].find(&end_marker) else {
                continue;
            };
            let stop = at + end + end_marker.len();
            if out[at..stop] != section {
                out.replace_range(at..stop, &section);
                changes.push(format!("updated section {id}"));
            }
            continue;
        }
        // Unmarked under the same heading (a brief from before the marker): replace it.
        let heading = section
            .lines()
            .find(|line| line.starts_with("## "))
            .map(|line| format!("\n{line}\n"));
        if let Some(at) = heading.as_deref().and_then(|heading| out.find(heading)) {
            let from = at + 1;
            // From the heading's own newline, so a heading right after it still ends the part.
            let base = at + heading.as_deref().map_or(0, str::len) - 1;
            let stop = ["\n## ", "\n# ", &format!("\n{SECTION_START}")]
                .iter()
                .filter_map(|next| out[base..].find(next).map(|i| base + i + 1))
                .min()
                .unwrap_or(out.len());
            let tail = if stop == out.len() { "\n" } else { "\n\n" };
            out.replace_range(from..stop, &format!("{section}{tail}"));
            changes.push(format!("updated section {id}"));
            continue;
        }
        match out.find("\n## Notes") {
            Some(at) => out.insert_str(at + 1, &format!("{section}\n\n")),
            None => {
                let trimmed = out.trim_end().len();
                out.truncate(trimmed);
                out.push_str("\n\n");
                out.push_str(&section);
                out.push('\n');
            }
        }
        changes.push(format!("added section {id}"));
    }
    (out, changes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hivey-migrate-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("scratch dir");
        dir.canonicalize().expect("canonical")
    }

    #[test]
    fn syncs_brief_sections_and_keeps_the_users_text() {
        let template = "# t\n\n<!-- hivey section: a -->\n## A\nnew a\n<!-- /hivey section: a -->\n\n\
                        <!-- hivey section: b -->\n## B\nnew b\n<!-- /hivey section: b -->\n\n## Notes\n";
        let brief = "# mine\n\nmy edits\n\n## Notes\n\nmy notes\n";
        let (out, changes) = sync_sections(brief, template);
        assert_eq!(changes, vec!["added section a", "added section b"]);
        assert!(
            out.starts_with("# mine\n\nmy edits\n\n<!-- hivey section: a -->"),
            "{out}"
        );
        assert!(
            out.contains("new b\n<!-- /hivey section: b -->\n\n## Notes\n\nmy notes\n"),
            "{out}"
        );
        // Up to date: nothing to do.
        assert!(sync_sections(&out, template).1.is_empty());
        // Edited inside the markers: back to the template; outside them: kept.
        let edited = out
            .replace("new a", "edited a")
            .replace("my notes", "my new notes");
        let (again, changes) = sync_sections(&edited, template);
        assert_eq!(changes, vec!["updated section a"]);
        assert_eq!(again, out.replace("my notes", "my new notes"));
        // No Notes section: appended at the end.
        let (end, _) = sync_sections("# mine\n", template);
        assert!(end.ends_with("<!-- /hivey section: b -->\n"), "{end}");
    }

    #[test]
    fn replaces_unmarked_sections_of_an_old_brief() {
        let template = "# t\n\n<!-- hivey section: a -->\n## A\nnew a\n<!-- /hivey section: a -->\n\n\
                        <!-- hivey section: b -->\n## B\nnew b\n<!-- /hivey section: b -->\n\n## Notes\n";
        let brief = "# mine\n\nintro\n\n## A\n\nold a\nmore old a\n\n## B\nold b\n\
                     <!-- hivey section: c -->\nc\n<!-- /hivey section: c -->\n\n## Notes\n\nmy notes\n";
        let (out, changes) = sync_sections(brief, template);
        assert_eq!(changes, vec!["updated section a", "updated section b"]);
        assert_eq!(
            out,
            "# mine\n\nintro\n\n<!-- hivey section: a -->\n## A\nnew a\n<!-- /hivey section: a -->\n\n\
             <!-- hivey section: b -->\n## B\nnew b\n<!-- /hivey section: b -->\n\n\
             <!-- hivey section: c -->\nc\n<!-- /hivey section: c -->\n\n## Notes\n\nmy notes\n"
        );
        // A missing section is added at the end; a heading right after another still ends it.
        let (end, _) = sync_sections("# mine\n\n## B\n## C\nmine\n", template);
        assert!(
            end.contains("<!-- /hivey section: b -->\n\n## C\nmine\n"),
            "{end}"
        );
    }

    #[test]
    fn the_real_template_marks_its_sections() {
        let ids: Vec<String> = template_sections(super::super::home::BRIEF)
            .into_iter()
            .map(|(id, _)| id)
            .collect();
        for id in [
            "what-you-do",
            "rules",
            "answering",
            "start",
            "machine-specific-changes",
            "docs",
        ] {
            assert!(ids.contains(&id.to_string()), "{ids:?}");
        }
        // A fresh brief is already in sync.
        assert!(
            sync_sections(super::super::home::BRIEF, super::super::home::BRIEF)
                .1
                .is_empty()
        );
    }

    #[test]
    fn moves_old_copies_aside_and_keeps_others() {
        let home = scratch("old");
        let commands = home.join(".claude/commands");
        std::fs::create_dir_all(&commands).expect("commands");
        std::fs::write(
            commands.join("wiki-ingest.md"),
            "---\nname: wiki-ingest\n---\n",
        )
        .expect("old");
        std::fs::write(commands.join("wiki-log.md"), "my own log command\n").expect("mine");
        let skill = home.join(".claude/skills/agents-create-wiki");
        std::fs::create_dir_all(&skill).expect("skill");
        std::fs::write(skill.join("SKILL.md"), "---\nname: agents-create-wiki\n").expect("skill");

        let report = retire_old_copies(&home, false).expect("retire");
        assert_eq!(report.len(), 2, "{report:?}");
        assert!(!commands.join("wiki-ingest.md").exists());
        assert!(home
            .join(".hivey/old/.claude/commands/wiki-ingest.md")
            .is_file());
        assert!(home
            .join(".hivey/old/.claude/skills/agents-create-wiki/SKILL.md")
            .is_file());
        assert!(commands.join("wiki-log.md").is_file(), "not hivey's: kept");
        assert!(retire_old_copies(&home, false).expect("again").is_empty());

        // A second old copy later doesn't overwrite the first one kept aside.
        std::fs::write(commands.join("wiki-ingest.md"), "---\nname: wiki-ingest\n").expect("old");
        retire_old_copies(&home, false).expect("third");
        assert!(home
            .join(".hivey/old/.claude/commands/wiki-ingest.md.2")
            .is_file());
    }

    #[cfg(unix)]
    #[test]
    fn moves_replaced_commands_and_codex_skills_once_their_skill_is_installed() {
        let home = scratch("replaced");
        let commands = home.join(".claude/commands");
        std::fs::create_dir_all(&commands).expect("commands");
        for name in ["hivey-wiki-log", "hivey-wiki-lint"] {
            std::fs::write(
                commands.join(format!("{name}.md")),
                format!("---\nname: {name}\n---\n"),
            )
            .expect("command");
        }
        let skill = |dir: PathBuf, name: &str| {
            std::fs::create_dir_all(&dir).expect("skill");
            std::fs::write(dir.join("SKILL.md"), format!("---\nname: {name}\n---\n"))
                .expect("SKILL.md");
        };
        // Only hivey-wiki-log's skill is installed: its command moves, hivey-wiki-lint's stays.
        skill(home.join(".claude/skills/hivey-wiki-log"), "hivey-wiki-log");
        // Codex: the old copy moves once ~/.agents/skills has the skill...
        skill(home.join(".codex/skills/hivey-codex"), "hivey-codex");
        skill(home.join(".agents/skills/hivey-codex"), "hivey-codex");
        // ...but not when the new one is only a link to the old one.
        skill(home.join(".codex/skills/hivey-grok"), "hivey-grok");
        std::os::unix::fs::symlink(
            home.join(".codex/skills/hivey-grok"),
            home.join(".agents/skills/hivey-grok"),
        )
        .expect("link");

        let report = retire_old_copies(&home, false).expect("retire");
        assert_eq!(report.len(), 2, "{report:?}");
        assert!(!commands.join("hivey-wiki-log.md").exists());
        assert!(home
            .join(".hivey/old/.claude/commands/hivey-wiki-log.md")
            .is_file());
        assert!(
            commands.join("hivey-wiki-lint.md").is_file(),
            "no skill yet"
        );
        assert!(!home.join(".codex/skills/hivey-codex").exists());
        assert!(home
            .join(".hivey/old/.codex/skills/hivey-codex/SKILL.md")
            .is_file());
        assert!(home.join(".codex/skills/hivey-grok/SKILL.md").is_file());
        assert!(home.join(".agents/skills/hivey-grok/SKILL.md").is_file());
    }

    #[cfg(unix)]
    #[test]
    fn links_tool_skills_for_codex_once() {
        let home = scratch("tool-skills");
        let skill = home.join(".claude/skills/envsave");
        std::fs::create_dir_all(&skill).expect("skill");
        std::fs::write(skill.join("SKILL.md"), "---\nname: envsave\n---\n").expect("skill");
        assert!(link_for_codex(&home, "envsave", true).is_some());
        assert!(!home.join(".agents/skills/envsave").exists());
        let line = link_for_codex(&home, "envsave", false).expect("linked");
        assert!(line.contains("linked"), "{line}");
        assert!(home.join(".agents/skills/envsave/SKILL.md").is_file());
        assert!(link_for_codex(&home, "envsave", false).is_none());
        assert!(link_for_codex(&home, "skylls", false).is_none());
    }
}
