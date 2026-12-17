"""Tests for agent_context.py's job question. Run: python3 -m unittest discover -s skills/hivey-agent-creator/tests"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "agent_context.py"
MARK = "ask the user what this session is for"


def run(source, **env):
    with tempfile.TemporaryDirectory() as root:
        base = {k: v for k, v in os.environ.items()
                if k not in ("HIVEY_ENV", "HIVEY_ASK_JOB", "HIVEY_JOB_ASKED", "CLAUDE_PROJECT_DIR")}
        base.update(env)
        r = subprocess.run([sys.executable, "-I", str(SCRIPT)], input=json.dumps({"source": source, "cwd": root}),
                           capture_output=True, text=True, env=base, timeout=30)
        assert r.returncode == 0, r.stderr
        return r.stdout


class JobQuestion(unittest.TestCase):
    def test_hivey_open_and_relaunch_ask(self):
        for source in ("startup", "resume"):
            self.assertIn(MARK, run(source, HIVEY_ENV="1"), source)

    def test_clear_asks_in_and_out_of_hivey(self):
        self.assertIn(MARK, run("clear", HIVEY_ENV="1"))
        self.assertIn(MARK, run("clear"))

    def test_quiet_outside_hivey_and_after_compaction(self):
        # a night job (claude -p in the agent folder, not in a hivey pane) and compaction never get the question
        self.assertNotIn(MARK, run("startup"))
        self.assertNotIn(MARK, run("compact", HIVEY_ENV="1"))

    def test_already_asked_at_launch_skips_only_startup(self):
        self.assertNotIn(MARK, run("startup", HIVEY_ENV="1", HIVEY_JOB_ASKED="1"))
        self.assertIn(MARK, run("clear", HIVEY_ENV="1", HIVEY_JOB_ASKED="1"))

    def test_opt_out_switches_it_off(self):
        for source in ("startup", "clear"):
            self.assertNotIn(MARK, run(source, HIVEY_ENV="1", HIVEY_ASK_JOB="0"), source)

    def test_question_explains_modes_and_never_blocks_automatic_messages(self):
        out = run("startup", HIVEY_ENV="1")
        for word in ("REPL", "Code Mode", "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE", "automatic"):
            self.assertIn(word, out)


if __name__ == "__main__":
    unittest.main()
