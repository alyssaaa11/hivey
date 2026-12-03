"""Tests for hivey-ask-mirror.py: the open AskUserQuestion file the hivey app's chat shows."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "hivey-ask-mirror.py"

QUESTIONS = [{"question": "Pick a color", "header": "Color", "multiSelect": False,
              "options": [{"label": "Red", "description": "r"}, {"label": "Green", "description": "g"}]}]


def event(kind, **extra):
    base = {"hook_event_name": kind, "session_id": "other-id", "cwd": "/x",
            "transcript_path": "/h/.claude/projects/-x/abc-123.jsonl"}
    base.update(extra)
    return base


class AskMirror(unittest.TestCase):
    def setUp(self):
        self.home = Path(tempfile.mkdtemp())
        self.file = self.home / ".hivey" / "questions" / "abc-123.json"

    def tearDown(self):
        shutil.rmtree(self.home, ignore_errors=True)

    def run_hook(self, payload):
        env = dict(os.environ, HOME=str(self.home))
        data = payload if isinstance(payload, str) else json.dumps(payload)
        out = subprocess.run([sys.executable, str(SCRIPT)], input=data, capture_output=True, text=True, env=env)
        self.assertEqual(out.returncode, 0)
        self.assertEqual(out.stdout, "")
        return out

    def test_a_question_is_written_under_the_log_name_and_cleared_when_answered(self):
        self.run_hook(event("PreToolUse", tool_name="AskUserQuestion", tool_use_id="t1",
                            tool_input={"questions": QUESTIONS}))
        record = json.loads(self.file.read_text())
        self.assertEqual(record["tool_use_id"], "t1")
        self.assertEqual(record["questions"], QUESTIONS)
        self.assertEqual(record["session"], "abc-123")
        self.run_hook(event("PostToolUse", tool_name="Bash"))
        self.assertTrue(self.file.exists(), "another tool's result leaves it")
        self.run_hook(event("PostToolUse", tool_name="AskUserQuestion"))
        self.assertFalse(self.file.exists())

    def test_a_new_prompt_or_the_end_of_the_turn_clears_it(self):
        for kind in ("UserPromptSubmit", "Stop"):
            self.run_hook(event("PreToolUse", tool_name="AskUserQuestion", tool_input={"questions": QUESTIONS}))
            self.assertTrue(self.file.exists())
            self.run_hook(event(kind))
            self.assertFalse(self.file.exists(), kind)

    def test_other_tools_and_junk_write_nothing(self):
        self.run_hook(event("PreToolUse", tool_name="Bash", tool_input={"command": "ls"}))
        self.run_hook(event("PreToolUse", tool_name="AskUserQuestion", tool_input={"questions": []}))
        self.run_hook(event("PreToolUse", tool_name="AskUserQuestion", transcript_path="",
                            session_id="../evil", tool_input={"questions": QUESTIONS}))
        self.run_hook("not json")
        self.assertFalse((self.home / ".hivey" / "questions").exists() and any((self.home / ".hivey" / "questions").iterdir()))


if __name__ == "__main__":
    unittest.main()
