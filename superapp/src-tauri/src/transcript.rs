//! Reads the newest Claude Code session log of a folder incrementally, so the UI can show a
//! hivey agent's conversation with rich rendering instead of terminal text.

use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
    time::SystemTime,
};

use serde::Serialize;

#[derive(Serialize, Debug, PartialEq)]
pub struct Chunk {
    /// File name of the session log, or None when the folder has none.
    pub file: Option<String>,
    /// Byte offset to pass back on the next call.
    pub offset: u64,
    /// True when `lines` starts over (new file, or the file shrank).
    pub reset: bool,
    pub lines: Vec<String>,
    /// The question the agent is waiting on in its terminal (AskUserQuestion), from the
    /// `hivey-ask-mirror.py` hook: Claude Code often logs it only once it is answered.
    pub pending: Option<serde_json::Value>,
}

/// Claude Code names a project's folder after its path with every non-alphanumeric char as `-`.
pub fn project_dir_name(root: &str) -> String {
    root.trim_end_matches('/')
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

fn newest_jsonl(dir: &Path) -> Option<String> {
    let mut best: Option<(SystemTime, String)> = None;
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".jsonl") {
            continue;
        }
        let Ok(m) = e.metadata().and_then(|m| m.modified()) else { continue };
        if best.as_ref().is_none_or(|(t, _)| m > *t) {
            best = Some((m, name));
        }
    }
    best.map(|(_, n)| n)
}

/// Lines appended since `offset` to the newest log. On a new file (or a first call) it returns
/// only the last `tail` complete lines and `reset: true`.
/// `want` names a session's own log (`<session id>.jsonl`); while that file is missing it reads
/// nothing (it shows once written). Without a session, the newest log in `dir` is read.
pub fn read_new(dir: &Path, want: Option<&str>, file: Option<&str>, offset: u64, tail: usize) -> Result<Chunk, String> {
    // A known session reads only its own log. A fresh one (a ＋ pane beside an agent in the same folder)
    // has none until its first message: it stays empty, as any other log there is another conversation.
    let name = match want {
        Some(w) => Some(format!("{w}.jsonl")).filter(|n| dir.join(n).is_file()),
        None => newest_jsonl(dir),
    };
    let Some(name) = name else {
        return Ok(Chunk { file: None, offset: 0, reset: true, lines: vec![], pending: None });
    };
    let path = dir.join(&name);
    let mut f = File::open(&path).map_err(|e| e.to_string())?;
    let len = f.metadata().map_err(|e| e.to_string())?.len();
    let same = file == Some(name.as_str()) && offset <= len;
    let start = if same { offset } else { 0 };
    f.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    // Only hand out complete lines; a half-written last line waits for the next call.
    let complete = buf.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
    let text = String::from_utf8_lossy(&buf[..complete]);
    let mut lines: Vec<String> = text.lines().filter(|l| !l.trim().is_empty()).map(str::to_string).collect();
    if !same && lines.len() > tail {
        lines = lines.split_off(lines.len() - tail);
    }
    Ok(Chunk { file: Some(name), offset: start + complete as u64, reset: !same, lines, pending: None })
}

/// The open question the hook wrote for the session log `file` (`<stem>.jsonl`), if any.
pub fn pending_question(questions: &Path, file: &str) -> Option<serde_json::Value> {
    let stem = file.strip_suffix(".jsonl")?;
    if stem.is_empty() || stem.contains(['/', '\\']) || stem.starts_with('.') {
        return None;
    }
    let text = std::fs::read_to_string(questions.join(format!("{stem}.json"))).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v.get("questions")?.as_array().filter(|q| !q.is_empty())?;
    Some(v)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn dir_name_matches_claude_code() {
        assert_eq!(project_dir_name("/Users/a/projects/hivey"), "-Users-a-projects-hivey");
        assert_eq!(project_dir_name("/Users/a/.hivey/agent/"), "-Users-a--hivey-agent");
    }

    #[test]
    fn reads_incrementally_and_skips_partial_lines() {
        let dir = std::env::temp_dir().join(format!("superapp-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("s.jsonl");
        std::fs::write(&p, "{\"a\":1}\n{\"b\":2}\n{\"c\":").unwrap();
        let c = read_new(&dir, None, None, 0, 10).unwrap();
        assert!(c.reset);
        assert_eq!(c.lines, vec!["{\"a\":1}", "{\"b\":2}"]);
        let mut f = std::fs::OpenOptions::new().append(true).open(&p).unwrap();
        f.write_all(b"3}\n").unwrap();
        let c2 = read_new(&dir, None, c.file.as_deref(), c.offset, 10).unwrap();
        assert!(!c2.reset);
        assert_eq!(c2.lines, vec!["{\"c\":3}"]);
        let c3 = read_new(&dir, None, None, 0, 1).unwrap();
        assert_eq!(c3.lines.len(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reads_the_wanted_session_not_the_newest() {
        let dir = std::env::temp_dir().join(format!("superapp-test-want-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("old.jsonl"), "{\"s\":\"old\"}\n").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(dir.join("new.jsonl"), "{\"s\":\"new\"}\n").unwrap();
        assert_eq!(read_new(&dir, Some("old"), None, 0, 10).unwrap().file.as_deref(), Some("old.jsonl"));
        // a session without its log yet reads nothing (not the newest, another conversation)
        assert_eq!(read_new(&dir, Some("fresh"), None, 0, 10).unwrap().file, None);
        assert_eq!(read_new(&dir, None, None, 0, 10).unwrap().file.as_deref(), Some("new.jsonl"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reads_the_pending_question_of_a_log() {
        let dir = std::env::temp_dir().join(format!("superapp-test-q-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("abc.json"), r#"{"tool_use_id":"t1","questions":[{"question":"Pick?"}]}"#).unwrap();
        std::fs::write(dir.join("empty.json"), r#"{"questions":[]}"#).unwrap();
        let q = pending_question(&dir, "abc.jsonl").unwrap();
        assert_eq!(q["tool_use_id"], "t1");
        assert!(pending_question(&dir, "empty.jsonl").is_none());
        assert!(pending_question(&dir, "none.jsonl").is_none());
        assert!(pending_question(&dir, "../abc.jsonl").is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn missing_folder_is_empty() {
        let c = read_new(Path::new("/nonexistent/superapp"), None, None, 0, 5).unwrap();
        assert_eq!(c.file, None);
    }
}
