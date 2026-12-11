"""Tests for hivey-missing-file.py: a missing file shows the real names in its folder."""
import json, os, subprocess, sys, tempfile, unittest
HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "hivey-missing-file.py")

def run(event):
    r = subprocess.run([sys.executable, HOOK], input=json.dumps(event), capture_output=True, text=True, timeout=10)
    return r.returncode, r.stdout, r.stderr

class T(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        os.makedirs(os.path.join(self.d, "wiki")); open(os.path.join(self.d, "wiki", "log.md"), "w").close()
        open(os.path.join(self.d, "CLAUDE.md"), "w").close()
    def ctx(self, out):
        return json.loads(out)["hookSpecificOutput"]["additionalContext"]
    def test_read_miss_lists_parent(self):
        rc, out, _ = run({"hook_event_name": "PostToolUseFailure", "tool_name": "Read", "cwd": self.d,
                          "tool_input": {"file_path": os.path.join(self.d, "log.md")}, "error": "File does not exist."})
        self.assertEqual(rc, 0); c = self.ctx(out)
        self.assertIn("wiki/", c); self.assertIn("CLAUDE.md", c); self.assertIn("don't guess", c)
    def test_missing_parent_uses_nearest_existing_folder(self):
        rc, out, _ = run({"hook_event_name": "PostToolUseFailure", "tool_name": "Read", "cwd": self.d,
                          "tool_input": {"file_path": os.path.join(self.d, "reports", "2026", "x.md")}, "error": "File does not exist."})
        self.assertIn("wiki/", self.ctx(out))
    def test_bash_ls_miss_with_relative_path(self):
        rc, out, _ = run({"hook_event_name": "PostToolUseFailure", "tool_name": "Bash", "cwd": self.d,
                          "tool_input": {"command": "ls wiki/logs"}, "error": "Exit code 1\nls: wiki/logs: No such file or directory"})
        self.assertIn("log.md", self.ctx(out))
    def test_other_failures_stay_silent(self):
        rc, out, _ = run({"hook_event_name": "PostToolUseFailure", "tool_name": "Bash", "cwd": self.d,
                          "tool_input": {"command": "python3 x.py"}, "error": "Exit code 1\nKeyError: 'a'"})
        self.assertEqual((rc, out), (0, ""))
    def test_link_glob_error_stays_silent(self):
        rc, out, _ = run({"hook_event_name": "PostToolUseFailure", "tool_name": "Bash", "cwd": self.d,
                          "tool_input": {"command": "curl https://x.com/a?b=1"}, "error": "Exit code 1\n(eval):1: no matches found: https://x.com/a?b=1"})
        self.assertEqual((rc, out), (0, ""))
    def test_bad_input_fails_open(self):
        r = subprocess.run([sys.executable, HOOK], input="not json", capture_output=True, text=True, timeout=10)
        self.assertEqual((r.returncode, r.stdout), (0, ""))
    def test_long_folder_is_capped_and_shows_no_contents(self):
        big = os.path.join(self.d, "big"); os.makedirs(big)
        for i in range(120): open(os.path.join(big, f"f{i:03}.txt"), "w").write("SECRETCONTENT")
        rc, out, _ = run({"hook_event_name": "PostToolUseFailure", "tool_name": "Read", "cwd": self.d,
                          "tool_input": {"file_path": os.path.join(big, "nope.txt")}, "error": "File does not exist."})
        c = self.ctx(out); self.assertIn("more", c); self.assertNotIn("SECRETCONTENT", c); self.assertLess(len(c), 2500)
    def test_secret_like_names_are_hidden(self):
        tok = "sk-" + "a1B2" * 6  # built at run time
        open(os.path.join(self.d, f"backup-{tok}.txt"), "w").close()
        open(os.path.join(self.d, "token=" + "x9" * 5), "w").close()
        rc, out, _ = run({"hook_event_name": "PostToolUseFailure", "tool_name": "Read", "cwd": self.d,
                          "tool_input": {"file_path": os.path.join(self.d, f"nope-{tok}.md")}, "error": "File does not exist."})
        c = self.ctx(out); self.assertNotIn(tok, c); self.assertNotIn("x9x9x9", c); self.assertIn("[hidden]", c)
        self.assertIn("CLAUDE.md", c)
    def test_random_looking_name_hidden_dates_kept(self):
        r = "Zq8" + "Lm4Tx9Wp2Kr7" + "Vn3"  # random-looking, no known prefix
        open(os.path.join(self.d, r + ".json"), "w").close(); open(os.path.join(self.d, "2026-12-09-failure-count.md"), "w").close()
        c = self.ctx(run({"hook_event_name": "PostToolUseFailure", "tool_name": "Read", "cwd": self.d,
                          "tool_input": {"file_path": os.path.join(self.d, "x.md")}, "error": "File does not exist."})[1])
        self.assertNotIn(r, c); self.assertIn("2026-12-09-failure-count.md", c)
    def test_sensitive_folder_never_listed(self):
        k = os.path.join(self.d, ".ssh"); os.makedirs(k); open(os.path.join(k, "id_work"), "w").close()
        rc, out, _ = run({"hook_event_name": "PostToolUseFailure", "tool_name": "Read", "cwd": self.d,
                          "tool_input": {"file_path": os.path.join(k, "id_rsa")}, "error": "File does not exist."})
        self.assertEqual((rc, out), (0, ""))

if __name__ == "__main__":
    unittest.main()
