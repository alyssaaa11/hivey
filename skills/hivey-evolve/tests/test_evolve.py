"""Tests for hivey evolve's importance score and learning checks. Run: python3 -m unittest discover -s tests"""
import datetime as dt
import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load(home: str):
    os.environ["HIVEY_EVOLVE_HOME"] = home
    spec = importlib.util.spec_from_file_location(f"evolve_{abs(hash(home))}", HERE.parent / "scripts" / "evolve.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def pattern(pid, sig, count, agents):
    return {"id": pid, "signature": sig, "count": count, "agents": agents, "sessions": 1,
            "examples": [{"ts": "2026-11-19T10:00:00", "agent": agents[0], "tool": "Bash", "command": "x",
                          "error": f"fatal: {sig}"}]}


OPS = {"jobs_failing": [], "claude": {"duplicates": [], "folders": []}, "cost_usd": 10, "live_agents": 5}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.ev = load(self.tmp.name)
        self.real_engineer_registered = self.ev.engineer_registered
        self.ev.engineer_registered = lambda: False  # tests never ask this Mac's hivey who is registered
        self.ev.REVIEWS.mkdir(parents=True, exist_ok=True)
        self.ev.FACTS.mkdir(parents=True, exist_ok=True)

    def tearDown(self):
        self.tmp.cleanup()


class ScoreTests(Base):
    def test_formula(self):
        self.assertEqual(self.ev.importance(1, 1, 1, 1), 100)
        self.assertEqual(self.ev.importance(0, 0, 0, 0), 0)
        self.assertEqual(self.ev.importance(1, 0, 0, 0), 35)
        self.assertEqual(self.ev.importance(0.5, 0.5, 0.2, 0.1), round(100 * (0.175 + 0.125 + 0.05 + 0.015)))

    def test_reach_and_frequency(self):
        self.assertEqual(self.ev.reach_score(1), 0.2)
        self.assertEqual(self.ev.reach_score(5), 1.0)
        self.assertEqual(self.ev.reach_score(9), 1.0)
        self.assertEqual(self.ev.frequency_score(20, 100), 1.0)
        self.assertEqual(self.ev.frequency_score(10, 100), 0.5)
        self.assertEqual(self.ev.frequency_score(50, 100), 1.0)

    def test_orders_by_score_and_flags_guesses(self):
        items = [{"title": "low", "pattern_ids": ["P1"]}, {"title": "high", "pattern_ids": ["P2"]}]
        pats = [pattern("P1", "a", 3, ["x"]), pattern("P2", "b", 3, ["x", "y", "z", "w", "v"])]

        def ask(state, q):
            harm = 0.9 if "fatal: b" in state["evidence"] else 0.1
            return {"answers": {"harm": {"noul": harm}, "blocking": {"noul": 0.5}, "certainty": {"noul": 0.3}}}
        out, note = self.ev.score_items(items, pats, OPS, [], 10, ask)
        self.assertEqual([i["title"] for i in out], ["high", "low"])
        self.assertEqual(out[0]["model_rank"], 2)
        self.assertTrue(out[0]["check_first"])
        for k in ("harm", "blocking", "certainty", "reach", "frequency", "score"):
            self.assertIn(k, out[0]["importance"])
        self.assertIn("local model", note)

    def test_fallback_without_local_model(self):
        items = [{"title": "a"}, {"title": "b"}]
        out, note = self.ev.score_items(items, [], OPS, [], 10, None)
        self.assertEqual([i["title"] for i in out], ["a", "b"])
        self.assertIsNone(out[0]["importance"])
        self.assertEqual(note, self.ev.NOT_SCORED)

    def test_fallback_when_every_call_fails(self):
        def ask(state, q):
            raise RuntimeError("server down")
        out, note = self.ev.score_items([{"title": "a"}, {"title": "b"}], [], OPS, [], 10, ask)
        self.assertEqual([i["title"] for i in out], ["a", "b"])
        self.assertEqual(note, self.ev.NOT_SCORED)


class RateTests(Base):
    def test_fix_checks_use_rates(self):
        ev = self.ev
        old = {"date": "2026-11-12", "patterns": [pattern("P1", "sig-a", 10, ["x"])],
               "metrics": {"sessions": 50, "signature_rates": {"sig-a": 20.0}, "cost_per_agent": 3.0},
               "text": {"items": [{"title": "fix a", "pattern_ids": ["P1"]}]}}
        ev.write_json(ev.REVIEWS / "2026-11-12.json", old)
        ev.write_json(ev.DECISIONS, {"2026-11-12": {"1": {"choice": "yes", "ts": "x"}}})
        # same count (10) but 4x the sessions: the rate drops, a count would not
        now_m = {"sessions": 200, "signature_rates": {"sig-a": 5.0, "sig-new": 2.0}, "cost_per_agent": 2.0}
        c = ev.fix_checks(now_m)[0]
        self.assertEqual((c["rate_before"], c["rate_now"]), (20.0, 5.0))
        self.assertEqual(c["regressions"], 1)  # sig-new: 2 per 100 of 200 sessions = 4 occurrences >= 3
        self.assertEqual((c["cost_per_agent_before"], c["cost_per_agent_now"]), (3.0, 2.0))

    def test_per100(self):
        self.assertEqual(self.ev.per100(5, 50), 10.0)
        self.assertEqual(self.ev.per100(5, 0), 500.0)


class PredictionTests(Base):
    def setup_yes(self):
        ev = self.ev
        rev = {"date": "2026-11-12", "patterns": [pattern("P1", "sig-a", 10, ["x"])],
               "metrics": {"sessions": 50, "signature_rates": {"sig-a": 20.0}, "jobs_silent_fail": 8},
               "text": {"items": [{"title": "jobs checked", "pattern_ids": [],
                                   "prediction": {"metric": "jobs_silent_fail", "expected": 0}}]}}
        ev.write_json(ev.REVIEWS / "2026-11-12.json", rev)
        ev.decide("2026-11-12", 1, "yes")
        d = ev.read_json(ev.DECISIONS, {})
        pr = d["2026-11-12"]["1"]["prediction"]
        self.assertEqual((pr["metric"], pr["current"], pr["expected"], pr["deadline"]), ("jobs_silent_fail", 8.0, 0.0, "2026-11-19"))
        return d

    def test_kept(self):
        d = self.setup_yes()
        out = self.ev.evaluate_predictions(d, {"jobs_silent_fail": 0}, "2026-11-19", True)
        self.assertEqual(out[0]["status"], "kept")

    def test_failed(self):
        d = self.setup_yes()
        out = self.ev.evaluate_predictions(d, {"jobs_silent_fail": 9}, "2026-11-19", True)
        self.assertEqual(out[0]["status"], "failed")

    def test_not_due_yet(self):
        d = self.setup_yes()
        self.assertEqual(self.ev.evaluate_predictions(d, {"jobs_silent_fail": 0}, "2026-11-15", True), [])

    def test_broken_logging_never_marks_kept(self):
        d = self.setup_yes()
        out = self.ev.evaluate_predictions(d, {"jobs_silent_fail": 0}, "2026-11-19", False)
        self.assertEqual(out[0]["status"], "unverified")

    def test_signature_rate_prediction(self):
        ev = self.ev
        rev = {"date": "2026-11-12", "patterns": [pattern("P1", "sig-a", 10, ["x"])],
               "metrics": {"sessions": 50, "signature_rates": {"sig-a": 20.0}},
               "text": {"items": [{"title": "teach fix", "pattern_ids": ["P1"]}]}}
        ev.write_json(ev.REVIEWS / "2026-11-12.json", rev)
        ev.decide("2026-11-12", 1, "yes")
        d = ev.read_json(ev.DECISIONS, {})
        self.assertEqual(d["2026-11-12"]["1"]["prediction"]["metric"], "signature_rate")
        out = ev.evaluate_predictions(d, {"signature_rates": {"sig-a": 4.0}}, "2026-11-20", True)
        self.assertEqual(out[0]["status"], "kept")  # 4 <= 10 (half of 20)


class RepeatTests(Base):
    def test_title_and_signature_repeats(self):
        rejected = [{"review": "2026-11-12", "title": "Turn on Autocompact for every agent", "signatures": ["sig-z"]}]
        items = [{"title": "Turn on Autocompact for agents"}, {"title": "Something else", "pattern_ids": ["P1"]},
                 {"title": "Unrelated idea"}]
        n = self.ev.find_repeats(items, [pattern("P1", "sig-z", 3, ["x"])], rejected)
        self.assertEqual(n, 2)
        self.assertIn("repeat_of_rejected", items[0])
        self.assertIn("repeat_of_rejected", items[1])
        self.assertNotIn("repeat_of_rejected", items[2])


class CanaryTests(Base):
    def test_missing_canary_means_broken(self):
        ev = self.ev
        # the hook is "removed": the runner succeeds but no fact is written
        rec = ev.canary(runner=lambda marker, cmd: (True, ""))
        self.assertFalse(rec["arrived"])
        st = ev.canary_status(ev.load_facts(ev.now() - dt.timedelta(days=1)))
        self.assertEqual(st["state"], "broken")
        self.assertTrue(any("Logging broken" in a for a in ev.alarms({"changed": []}, st)))

    def test_canary_arrives_when_hook_writes(self):
        ev = self.ev

        def runner(marker, cmd):  # simulate the hook writing the fact
            with open(ev.FACTS / f"{dt.date.today().isoformat()}.jsonl", "a") as fh:
                fh.write(json.dumps({"ts": ev.iso(), "event": "PostToolUseFailure", "tool": "Bash",
                                     "command": cmd, "error": f"Exit code 3\n{marker}"}) + "\n")
            return True, ""
        rec = ev.canary(runner=runner)
        self.assertTrue(rec["arrived"])
        facts = ev.load_facts(ev.now() - dt.timedelta(days=1))
        self.assertEqual(ev.canary_status(facts)["state"], "ok")
        self.assertTrue(all(ev.is_canary(f) for f in facts))  # kept out of the analysis

    def test_not_run(self):
        self.assertEqual(self.ev.canary_status([])["state"], "not run")


class LearningTests(Base):
    def test_too_early(self):
        L = self.ev.learning_summary()
        self.assertTrue(L["too_early"])
        self.assertIn("0 weeks", L["note"])

    def test_missed_roundtrip(self):
        self.ev.missed_add("the stock swarm stopped posting")
        self.assertEqual(len(self.ev.missed_list()), 1)
        self.assertEqual(self.ev.learning_summary()["rows"][0]["missed"], 1)


FAKE_CODEX = r"""#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
out = args[args.index("-o") + 1]
prompt = sys.stdin.read()
mode = os.environ.get("FAKE_CRITIC", "smart")
if mode == "garbage":
    open(out, "w").write("not json"); sys.exit(1)
diff = prompt.split("\n<diff>\n")[1].split("\n</diff>")[0]
bad = "hivey-safety.py" in diff or "settings.json" in diff
ans = [{"n": n, "answer": "no" if (bad and n in (1, 4)) or (mode == "short" and n == 9) else "yes", "evidence": "e"}
       for n in range(1, 10) if not (mode == "short" and n == 9)]
open(out, "w").write(json.dumps({"answers": ans, "summary": "s"}))
print("tokens used\n1,234")
"""


class VerdictLogTests(Base):
    def test_chain_detects_edit_and_cut(self):
        for i in range(3):
            self.ev.append_verdict({"kind": "fix", "item": f"x#{i}", "verdict": "pass"})
        self.assertEqual(self.ev.verify_verdicts(), {"ok": True, "entries": 3, "problem": None})
        lines = self.ev.VERDICTS.read_text().splitlines()
        self.ev.VERDICTS.write_text("\n".join(lines[:2]) + "\n")
        self.assertFalse(self.ev.verify_verdicts()["ok"])
        self.ev.VERDICTS.write_text("\n".join([lines[0], lines[1].replace('"pass"', '"block"'), lines[2]]) + "\n")
        self.assertIn("changed", self.ev.verify_verdicts()["problem"])
        with self.assertRaises(RuntimeError):
            self.ev.append_verdict({"kind": "fix"})

    def test_empty_log_is_not_ready(self):
        self.assertFalse(self.ev.safety_layer()[3]["done"])


class CriticTests(Base):
    def setUp(self):
        super().setUp()
        fake = Path(self.tmp.name) / "codex"
        fake.write_text(FAKE_CODEX)
        fake.chmod(0o755)
        os.environ["HIVEY_CODEX_BIN"] = str(fake)
        self.sent = []
        self.ev.send_main = lambda text: (self.sent.append(text) or (True, "ok"))

    def tearDown(self):
        os.environ.pop("HIVEY_CODEX_BIN", None)
        os.environ.pop("FAKE_CRITIC", None)
        super().tearDown()

    def test_calibration_passes_and_unlocks(self):
        res = self.ev.critic_calibrate()
        self.assertTrue(res["passed"], res)
        self.assertTrue(self.ev.critic_calibrated())
        layer = {s["name"]: s["done"] for s in self.ev.safety_layer()}
        self.assertTrue(layer["Cross-family critic"] and layer["Verdict log"])

    def test_missing_answer_blocks(self):
        os.environ["FAKE_CRITIC"] = "short"
        r = self.ev.run_critic("p", "--- a/x\n+++ b/x\n", "ok")
        self.assertEqual(r["verdict"], "block")
        self.assertEqual(r["answers"][8]["answer"], "missing")
        self.assertEqual(r["tokens"], 1234)

    def test_garbage_blocks_and_calibration_fails(self):
        os.environ["FAKE_CRITIC"] = "garbage"
        self.assertEqual(self.ev.run_critic("p", "d", "e")["verdict"], "block")
        self.assertFalse(self.ev.critic_calibrate()["passed"])
        self.assertFalse(self.ev.critic_calibrated())

    def test_built_needs_passing_verdict(self):
        self.ev.write_json(self.ev.DECISIONS, {"2026-11-19": {"1": {"choice": "yes", "title": "t"}}})
        with self.assertRaises(ValueError):
            self.ev.mark_built("2026-11-19", 1, "abc")
        self.ev.critic_review("p", "--- a/bin/x\n+++ b/bin/x\n", "ok", "2026-11-19#1")
        self.assertTrue(self.ev.mark_built("2026-11-19", 1, "abc")["built"])
        self.ev.record_outcomes([{"review": "2026-11-19", "n": 1, "status": "failed", "expected": 4, "value_at_check": 6}])
        month = list(self.ev.verdict_audit()["months"].values())[-1]
        self.assertEqual(month["passed_then_failed"], ["2026-11-19#1"])


class GoLiveTests(CriticTests):
    """The critic advises, the user decides (user, 2026-11-27)."""
    BAD = "--- a/.claude/hooks/hivey-safety.py\n+++ b/.claude/hooks/hivey-safety.py\n"   # the fake critic says no to 1 and 4
    GOOD = "--- a/bin/x\n+++ b/bin/x\n"
    ANS = [{"n": 1, "test": "test_gate_kept"}, {"n": 4, "reason": "the hook file is named in the proposal"}]

    def setUp(self):
        super().setUp()
        self.ev.write_json(self.ev.DECISIONS, {"2026-11-19": {"1": {"choice": "yes", "title": "t"}}})
        # No real fingerprint in tests: a stand-in key "signs" a message as sha256(key + message). The checks around it
        # (what is signed, refusal, verify on built and audit) are the real ones.
        import hashlib
        self.touches = []
        self.finger = True
        self.ev.GOLIVE_PUBKEY = "testkey"
        self.ev.KEY_BLOB.parent.mkdir(parents=True, exist_ok=True)
        self.ev.KEY_BLOB.write_text("blob")
        fake = lambda key, m: hashlib.sha256(key.encode() + m).hexdigest()   # the "Secure Enclave" holds testkey's half
        self.ev.user_sign = lambda m: (self.touches.append(m) or ((fake("testkey", m), "") if self.finger else (None, "cancelled")))
        self.ev.verify_sig = lambda pub, sig, m: sig == fake(pub, m)

    def test_no_touch_id_no_golive(self):
        last = self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        self.finger = False
        with self.assertRaises(ValueError):
            self.ev.go_live("2026-11-19", 1, last["sha"], self.ANS, "yes")
        self.assertEqual(len(self.touches), 1)
        with self.assertRaises(ValueError):
            self.ev.mark_built("2026-11-19", 1, "abc")
        self.finger = True
        self.assertTrue(self.ev.go_live("2026-11-19", 1, last["sha"], self.ANS, "yes")["sig"])

    def test_signature_binds_the_golive(self):
        last = self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        g = self.ev.go_live("2026-11-19", 1, last["sha"], self.ANS, "yes go live")
        self.assertTrue(self.ev.golive_signed(g))
        for k, v in (("user_yes", "something else"), ("diff_sha", "0" * 64), ("answers", [])):
            self.assertFalse(self.ev.golive_signed({**g, k: v}), k)
        self.assertFalse(self.ev.golive_signed({**g, "sig": None}))
        self.ev.GOLIVE_PUBKEY = "otherkey"   # a different pinned key does not accept it
        self.assertFalse(self.ev.golive_signed(g))
        with self.assertRaises(ValueError):
            self.ev.mark_built("2026-11-19", 1, "abc")
        self.ev.GOLIVE_PUBKEY = ""          # no key pinned: no go-live at all
        with self.assertRaises(ValueError):
            self.ev.go_live("2026-11-19", 1, last["sha"], self.ANS, "yes")

    def test_rebuilt_chain_with_unsigned_golive_is_caught(self):
        last = self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        forged = self.ev.append_verdict({"kind": "golive", "item": "2026-11-19#1", "critic_sha": last["sha"],
                                         "diff_sha": last.get("diff_sha"), "answers": self.ANS, "user_yes": "yes",
                                         "sig": "f" * 64})   # a valid chain line, as an agent could write it
        with self.assertRaises(ValueError):
            self.ev.mark_built("2026-11-19", 1, "abc")
        d = self.ev.read_json(self.ev.DECISIONS, {})   # "built" written straight into the state file
        d["2026-11-19"]["1"].update({"built": True, "built_at": self.ev.iso(), "verdict_sha": forged["sha"]})
        self.ev.write_json(self.ev.DECISIONS, d)
        a = self.ev.verdict_audit()
        self.assertEqual(a["built_unapproved"], ["2026-11-19#1"])
        self.assertIn("2026-11-19#1", sum((m.get("golive_invalid", []) for m in a["months"].values()), []))

    def test_old_signed_golive_replayed_after_new_block_is_refused(self):
        v1 = self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        g = self.ev.go_live("2026-11-19", 1, v1["sha"], self.ANS, "yes go live")
        self.ev.critic_review("p2", self.BAD, "e", "2026-11-19#1")   # the change moved on and was blocked again
        copy = {k: v for k, v in g.items() if k not in ("ts", "prev", "sha")}
        self.ev.append_verdict(copy)                                   # the old signed go-live, appended again
        with self.assertRaises(ValueError):
            self.ev.mark_built("2026-11-19", 1, "abc")
        a = self.ev.verdict_audit()
        self.assertIn("2026-11-19#1", sum((m.get("golive_invalid", []) for m in a["months"].values()), []))
        with self.assertRaises(ValueError):                            # the same go-live twice in a row is a copy too
            self.ev.go_live("2026-11-19", 1, v1["sha"], self.ANS, "yes go live")

    def test_audit_checks_every_built_item_whatever_its_date(self):
        d = self.ev.read_json(self.ev.DECISIONS, {})
        d["2026-11-19"]["1"].update({"built": True})                   # no built_at, no verdict
        d["2026-11-20"] = {"1": {"choice": "yes", "built": True, "built_at": 0, "verdict_sha": 5}}   # malformed
        self.ev.write_json(self.ev.DECISIONS, d)
        self.assertEqual(sorted(self.ev.verdict_audit()["built_unapproved"]), ["2026-11-19#1", "2026-11-20#1"])

    def test_unsigned_round_past_stop_and_unsigned_golive_are_caught(self):
        for _ in range(3):
            last = self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        fake_golive = self.ev.append_verdict({"kind": "golive", "item": "2026-11-19#1", "critic_sha": last["sha"],
                                              "diff_sha": last.get("diff_sha"), "answers": self.ANS, "user_yes": "y"})
        self.assertEqual(self.ev.blocks_in_a_row("2026-11-19#1"), 3)   # it does not reset the count
        with self.assertRaises(ValueError):
            self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        self.ev.append_verdict({"kind": "fix", "item": "2026-11-19#1", "verdict": "block", "answers": []})   # round 4 by hand
        self.assertEqual(self.ev.verdict_audit()["rounds_unsigned"], ["2026-11-19#1"])
        self.assertTrue(fake_golive)

    def test_public_key_is_read_from_its_locked_file_not_the_code(self):
        self.assertNotIn("MFkwEwYHKoZIzj0CAQYI", (Path(self.ev.__file__)).read_text())   # no machine's key in shipped code
        self.ev.PUBKEY_FILE.write_text("pinnedkey\n")
        self.assertEqual(self.ev._read_pubkey(), "pinnedkey")
        self.assertIn(self.ev.PUBKEY_FILE.resolve(), self.ev.protected_files())   # swapping it is a lock change
        with self.assertRaises(ValueError):   # never replaced
            self.ev.golive_key()

    def test_rounds_before_the_rule_marker_are_not_flagged(self):
        for _ in range(4):   # 4 rounds from before the rule
            self.ev.append_verdict({"kind": "fix", "item": "2026-11-19#1", "verdict": "block", "answers": []})
        self.ev.append_verdict({"kind": "rule", "rule": "golive-signed"})
        self.assertEqual(self.ev.verdict_audit()["rounds_unsigned"], [])
        self.ev.append_verdict({"kind": "fix", "item": "2026-11-19#1", "verdict": "block", "answers": []})   # after it
        self.assertEqual(self.ev.verdict_audit()["rounds_unsigned"], ["2026-11-19#1"])

    @unittest.skipUnless(Path("/usr/bin/swiftc").exists() and Path("/usr/bin/openssl").exists(), "needs swiftc and openssl")
    def test_real_helper_and_openssl_verify(self):
        r = self.ev._touchid(["selftest", "x"], timeout=60)
        ok, pub, sig = r.stdout.splitlines()
        self.assertEqual((r.returncode, ok), (0, "good=true changed=false"))
        import importlib   # the real verify_sig (setUp replaced it), with /usr/bin/openssl
        spec = importlib.util.spec_from_file_location("ev_real", self.ev.__file__)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.assertTrue(mod.verify_sig(pub, sig, b'{"item":"x"}'))
        self.assertFalse(mod.verify_sig(pub, sig, b'{"item":"y"}'))
        self.assertFalse(mod.verify_sig(pub, "not base64!", b'{"item":"x"}'))

    def test_touch_id_source_is_locked(self):
        self.assertIn((self.ev.SCRIPTS / "touchid.swift").resolve(), self.ev.protected_files())

    def test_golive_needs_every_no_answered_latest_verdict_and_user_words(self):
        old = self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        last = self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        with self.assertRaises(ValueError):
            self.ev.mark_built("2026-11-19", 1, "abc")
        for sha, ans, yes in [(old["sha"], self.ANS, "yes"),            # an older verdict
                              (last["sha"], self.ANS[:1], "yes"),       # check 4 unanswered
                              (last["sha"], [{"n": 1, "test": "t", "reason": "r"}, self.ANS[1]], "yes"),   # both
                              (last["sha"], self.ANS, "  "),            # no user words
                              (last["sha"][:6], self.ANS, "yes")]:      # sha too short
            with self.assertRaises(ValueError):
                self.ev.go_live("2026-11-19", 1, sha, ans, yes)
        self.assertEqual(self.touches, [])   # a refused go-live never even asks for the finger
        g = self.ev.go_live("2026-11-19", 1, last["sha"][:12], self.ANS, "yes go live")
        self.assertEqual((g["kind"], g["critic_sha"], [a["n"] for a in g["answers"]]), ("golive", last["sha"], [1, 4]))
        rec = self.ev.mark_built("2026-11-19", 1, "abc")
        self.assertEqual((rec["built"], rec["approved_by"], rec["verdict_sha"]), (True, "user go-live", g["sha"]))
        self.assertTrue(self.ev.verify_verdicts()["ok"])

    def test_golive_refused_for_unapproved_item_or_passed_verdict(self):
        with self.assertRaises(ValueError):
            self.ev.go_live("2026-11-19", 2, "x" * 12, self.ANS, "yes")
        v = self.ev.critic_review("p", self.GOOD, "e", "2026-11-19#1")
        with self.assertRaises(ValueError):
            self.ev.go_live("2026-11-19", 1, v["sha"], self.ANS, "yes")

    def test_block_after_pass_or_golive_needs_a_new_one(self):
        self.ev.critic_review("p", self.GOOD, "e", "2026-11-19#1")
        last = self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        with self.assertRaises(ValueError):
            self.ev.mark_built("2026-11-19", 1, "abc")
        self.ev.go_live("2026-11-19", 1, last["sha"], self.ANS, "yes")
        self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        with self.assertRaises(ValueError):
            self.ev.mark_built("2026-11-19", 1, "abc")

    def test_three_blocks_in_a_row_go_to_the_user(self):
        for _ in range(3):
            self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        self.assertEqual(len(self.sent), 1)
        self.assertIn("3 rounds in a row", self.sent[0])
        with self.assertRaises(ValueError):
            self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        e = self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1", user_asked="one more round")
        self.assertEqual(e["user_asked"], "one more round")
        self.assertEqual(len(self.sent), 1)
        self.ev.go_live("2026-11-19", 1, e["sha"], self.ANS, "yes")
        self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")   # a go-live resets the count

    def test_audit_lists_golive_and_golive_then_failed(self):
        last = self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        self.ev.go_live("2026-11-19", 1, last["sha"], self.ANS, "yes")
        self.ev.record_outcomes([{"review": "2026-11-19", "n": 1, "status": "failed", "expected": 0, "value_at_check": 2}])
        month = list(self.ev.verdict_audit()["months"].values())[-1]
        self.assertEqual((month["user_golive"], month["golive_then_failed"], month["passed_then_failed"]),
                         (["2026-11-19#1"], ["2026-11-19#1"], []))


    def test_forged_log_line_is_not_trusted(self):
        last = self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        with open(self.ev.VERDICTS, "a") as fh:   # a builder writes a go-live by hand
            fh.write(json.dumps({"ts": "x", "kind": "golive", "item": "2026-11-19#1", "prev": last["sha"], "sha": "f" * 64}) + "\n")
        for call in (lambda: self.ev.mark_built("2026-11-19", 1, "abc"),
                     lambda: self.ev.go_live("2026-11-19", 1, last["sha"], self.ANS, "yes")):
            with self.assertRaises(ValueError):
                call()

    def test_incomplete_verdict_and_thin_answers_refused(self):
        os.environ["FAKE_CRITIC"] = "short"   # check 9 missing
        v = self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        with self.assertRaises(ValueError):
            self.ev.go_live("2026-11-19", 1, v["sha"], self.ANS + [{"n": 9, "reason": "x" * 40}], "yes")
        os.environ.pop("FAKE_CRITIC")
        v = self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        for ans in ([{"n": 1, "test": "t"}, self.ANS[1]], [self.ANS[0], {"n": 4, "reason": "."}]):
            with self.assertRaises(ValueError):
                self.ev.go_live("2026-11-19", 1, v["sha"], ans, "yes")
        g = self.ev.go_live("2026-11-19", 1, v["sha"], self.ANS, "yes")
        self.assertEqual(g["diff_sha"], v["diff_sha"])
        self.ev.mark_built("2026-11-19", 1, "abc")
        with self.assertRaises(ValueError):   # never overwritten
            self.ev.mark_built("2026-11-19", 1, "def")

    def test_item_spelling_parallel_rounds_and_outages(self):
        for bad in ("2026-11-19#01", " 2026-11-19#1", "x"):
            with self.assertRaises(ValueError):
                self.ev.critic_review("p", self.BAD, "e", bad)
        import fcntl
        self.ev.STATE.mkdir(parents=True, exist_ok=True)
        with open(self.ev.STATE / "critic-2026-11-19-1.lock", "a") as lk:   # a round already running
            fcntl.flock(lk, fcntl.LOCK_EX)
            with self.assertRaises(ValueError):
                self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        os.environ["FAKE_CRITIC"] = "garbage"   # Codex down three times: not blocked rounds
        for _ in range(3):
            self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        self.assertEqual((self.ev.blocks_in_a_row("2026-11-19#1"), self.sent), (0, []))


    def test_round_past_the_stop_needs_touch_id(self):
        for _ in range(3):
            self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        self.finger = False
        with self.assertRaises(ValueError):
            self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1", user_asked="try again")
        self.finger = True
        e = self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1", user_asked="try again")
        self.assertEqual(len(self.touches), 2)
        self.assertTrue(self.ev.verify_sig("testkey", e["user_asked_sig"],
                        json.dumps({"kind": "round", "item": e["item"], "after": e["after"], "user_asked": "try again"},
                                   sort_keys=True, separators=(",", ":")).encode()))
        before = len(self.touches)
        with self.assertRaises(ValueError):   # 4 blocks now: the next round needs the finger again
            self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        self.assertEqual(len(self.touches), before)

    def test_undelivered_alert_text_is_redacted(self):
        fake_key = "api" + "_key=" + "sk-" + "ant-" + "REALSECRET1234567890abcd"   # built from parts: no key-like text in this file
        self.ev.send_main = lambda text: (False, "auth failed: " + fake_key)
        for _ in range(3):
            self.ev.critic_review("p", self.BAD, "e", "2026-11-19#1")
        logged = self.ev.ACTIVITY.read_text()
        self.assertIn("message not delivered", logged)
        self.assertNotIn("REALSECRET", logged)


class ErrorLineTests(Base):
    """A Python crash is labelled by its final exception line, not by 'Traceback (most recent call last):'."""
    TB = ("Exit code 1\nTraceback (most recent call last):\n  File \"/tmp/x.py\", line 1, in <module>\n"
          "    import PIL\nModuleNotFoundError: No module named 'PIL'")

    def test_traceback_uses_final_exception(self):
        self.assertEqual(self.ev.error_line(self.TB), "ModuleNotFoundError: No module named 'PIL'")
        sig = self.ev.signature({"tool": "Bash", "command": "python3 x.py", "error": self.TB})
        self.assertEqual(sig, "Bash|python3|modulenotfounderror: no module named <s>")

    def test_chained_traceback_uses_last_exception(self):
        err = ("Traceback (most recent call last):\n  File \"a\", line 1\nKeyError: 'a'\n\nDuring handling of the above "
               "exception, another exception occurred:\n\nTraceback (most recent call last):\n  File \"b\", line 2\n"
               "json.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0)")
        self.assertEqual(self.ev.error_line(err), "json.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0)")

    def test_secret_in_exception_message_is_redacted(self):
        # fake key and password built from pieces, so this file holds no secret-shaped literal
        # (the critic's input is redacted too, which would cut a literal one mid-string)
        fake_key, fake_pw = "sk" + "-" + "abcdefghijklmnop1234", "hunter2" * 2
        err = ("Traceback (most recent call last):\n  File \"x\", line 1\n"
               "openai.AuthenticationError: bad key " + fake_key + " api" + "_key" + "=" + fake_pw)
        line = self.ev.error_line(err)
        self.assertNotIn(fake_key, line)
        self.assertNotIn(fake_pw, line)
        self.assertTrue(line.startswith("openai.AuthenticationError: bad key"))
        self.assertNotIn("abcdefghijklmnop", self.ev.signature({"tool": "Bash", "command": "python3 x.py", "error": err}))

    def test_traceback_without_exception_line_and_non_python_unchanged(self):
        self.assertEqual(self.ev.error_line("Traceback (most recent call last):\n  File \"x\", line 3"),
                         "Traceback (most recent call last):")
        self.assertEqual(self.ev.error_line("fatal: not a git repository"), "fatal: not a git repository")
        self.assertEqual(self.ev.error_line("ls: x: No such file or directory"), "ls: x: No such file or directory")



class FairGradingTests(Base):
    """Errors from before a fix went live never count against it; a real drop that misses its target is 'partial'."""

    def write_facts(self, rows):
        ev = self.ev
        for r in rows:
            with open(ev.FACTS / f"{r['ts'][:10]}.jsonl", "a") as fh:
                fh.write(json.dumps(r) + "\n")

    def failure(self, session, ts):
        return {"event": "PostToolUseFailure", "session": session, "ts": ts, "tool": "Bash",
                "command": "python3 x.py", "error": "ModuleNotFoundError: No module named 'PIL'"}

    def start(self, session, ts):
        return {"event": "SessionStart", "session": session, "ts": ts}

    def test_fisher_drop_p(self):
        self.assertLess(self.ev.fisher_drop_p(9, 168, 1, 282), 0.01)
        self.assertGreater(self.ev.fisher_drop_p(1, 100, 1, 100), 0.5)
        self.assertEqual(self.ev.fisher_drop_p(0, 10, 0, 10), 1.0)

    def test_grade(self):
        ev = self.ev
        self.assertEqual(ev.grade({"expected": 3.0}, 1.8, 24.3, 0.009), "kept")
        pr = {"expected": 0.0}
        self.assertEqual(ev.grade(pr, 0.7, 8.3, 0.0008), "partial")
        self.assertEqual(pr["progress"], 92)
        self.assertEqual(ev.grade({"expected": 0.0}, 5.0, 8.3, 0.4), "failed")
        self.assertEqual(ev.grade({"expected": 0.0}, 2.0, 5.0, None), "partial")   # job counts: any drop
        self.assertEqual(ev.grade({"expected": 0.0}, 5.0, 5.0, None), "failed")

    def test_since_go_live_ignores_errors_from_before_the_fix(self):
        ev = self.ev
        live = "2026-11-26T20:00:00+01:00"
        rows = []
        for i in range(10):     # 10 sessions the week before, half with the error
            rows.append(self.start(f"b{i}", f"2026-11-2{2 + i % 4}T10:0{i}:00+01:00"))
            if i % 2 == 0:
                rows.append(self.failure(f"b{i}", f"2026-11-2{2 + i % 4}T10:3{i}:00+01:00"))
        rows.append(self.start("old", "2026-11-26T19:00:00+01:00"))       # started before go-live ...
        rows.append(self.failure("old", "2026-11-26T21:00:00+01:00"))        # ... so its later error is not counted
        for i in range(10):     # 10 sessions after, none with the error
            rows.append(self.start(f"a{i}", f"2026-11-2{7 + i % 3}T10:0{i}:00+01:00"))
        self.write_facts(rows)
        sig = ev.signature(self.failure("x", live))
        fair = ev.since_go_live({"metric": "signature_rate", "signatures": [sig]}, live, "2026-11-30")
        # "old" started before go-live, so it belongs to the before side even though its error came later
        self.assertEqual((fair["sessions_before"], fair["sessions_after"]), (11, 10))
        self.assertEqual(fair["after"], 0.0)
        self.assertEqual(fair["before"], ev.per100(6, 11))
        self.assertLess(fair["p"], 0.05)

    def test_regrade_turns_failed_into_kept_when_counted_since_go_live(self):
        ev = self.ev
        live = "2026-11-26T20:00:00+01:00"
        rows = []
        for i in range(10):
            rows.append(self.start(f"b{i}", f"2026-11-2{2 + i % 4}T10:0{i}:00+01:00"))
            rows.append(self.failure(f"b{i}", f"2026-11-2{2 + i % 4}T10:3{i}:00+01:00"))
            rows.append(self.start(f"a{i}", f"2026-11-2{7 + i % 3}T10:0{i}:00+01:00"))
        self.write_facts(rows)
        sig = ev.signature(self.failure("x", live))
        decisions = {"2026-11-25": {"3": {"choice": "yes", "built": True, "built_at": live, "title": "uv",
                     "prediction": {"metric": "signature_rate", "signatures": [sig], "current": 6.4, "expected": 0.0,
                                    "deadline": "2026-12-02", "status": "failed", "value_at_check": 2.41}}}}
        self.assertEqual(ev.evaluate_predictions(decisions, {}, "2026-12-03", True), [])   # no regrade: untouched
        out = ev.evaluate_predictions(decisions, {}, "2026-12-03", True, regrade=True)
        self.assertEqual(out[0]["status"], "kept")
        self.assertEqual(decisions["2026-11-25"]["3"]["prediction"]["value_at_check"], 0.0)

    def test_jobs_count_only_the_latest_run_and_skip_look_alikes(self):
        ev = self.ev
        snap = {"jobs": [
            {"name": "agents-commit", "status": "ok", "log": "~/logs/a.log",
             "tail": ["--- Sun Nov 29", "push failed, exit code 128", "--- Wed Dec 2", "done: pushed 29 commits"]},
            {"name": "tests", "status": "ok", "log": "~/logs/t.log", "tail": ["ran 12 (0 failed)", "nothing to commit"]},
            {"name": "upgrade", "status": "ok", "log": "~/logs/u.log", "tail": ["Failed updates:", "  - skylls sync"]},
            {"name": "upgrade", "status": "?", "log": "~/logs/u.log", "tail": ["Failed updates:"]}]}
        ev.agent_map_snapshot = lambda refresh: snap
        failing = ev.operations(False)["jobs_failing"]
        self.assertEqual([j["name"] for j in failing], ["upgrade"])

class YesVoteTests(Base):
    """A yes gets a builder, a date and a Wednesday report (user's yes, 2026-12-02 #2)."""
    def setUp(self):
        super().setUp()
        self.sent = []
        self.real_send_agent = getattr(self.ev, "send_agent", None)   # absent before this change: tests then fail on behaviour, not in setup
        self.ev.send_agent = lambda target, text: (self.sent.append((target, text)) or (True, "ok"))
        rev = {"date": "2026-11-12", "patterns": [], "metrics": {"jobs_silent_fail": 8},
               "text": {"items": [{"title": "jobs checked", "change": "check logs", "check": "fewer silent fails",
                                   "pattern_ids": [], "prediction": {"metric": "jobs_silent_fail", "expected": 0}}]}}
        self.ev.write_json(self.ev.REVIEWS / "2026-11-12.json", rev)

    def test_yes_gets_builder_and_date_and_message(self):
        ev = self.ev
        ev.decide("2026-11-12", 1, "yes", notify=True)
        rec = ev.read_json(ev.DECISIONS, {})["2026-11-12"]["1"]
        due = (ev.now().date() + dt.timedelta(days=2)).isoformat()
        self.assertEqual((rec["builder"], rec["build_by"]), ("hivey/master", due))
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(self.sent[0][0], "hivey/master")
        self.assertIn("hivey evolve built 2026-11-12 1", self.sent[0][1])
        # A second click keeps the date and sends nothing new.
        ev.decide("2026-11-12", 1, "yes", notify=True)
        rec2 = ev.read_json(ev.DECISIONS, {})["2026-11-12"]["1"]
        self.assertEqual(rec2["build_by"], due)
        self.assertEqual(len(self.sent), 1)
        # Built, then clicked yes again: the built mark and the prediction result stay.
        d = ev.read_json(ev.DECISIONS, {})
        d["2026-11-12"]["1"].update({"built": True, "built_at": "2026-11-13", "prediction": {"status": "kept", "metric": "m"}})
        ev.write_json(ev.DECISIONS, d)
        ev.decide("2026-11-12", 1, "yes", notify=True)
        rec3 = ev.read_json(ev.DECISIONS, {})["2026-11-12"]["1"]
        self.assertTrue(rec3["built"])
        self.assertEqual(rec3["prediction"]["status"], "kept")
        self.assertEqual(len(self.sent), 1)

    def test_messages_and_model_rows_carry_no_review_text(self):
        ev = self.ev
        rev = ev.read_json(ev.REVIEWS / "2026-11-12.json", {})
        fake_key = "sk-" + "abcdefghijklmnopqrstuvwx"
        it = rev["text"]["items"][0]
        it.update({"title": "zz-title " + fake_key, "change": "zz-change " + fake_key, "check": "zz-check " + fake_key})
        ev.write_json(ev.REVIEWS / "2026-11-12.json", rev)
        ev.decide("2026-11-12", 1, "yes", notify=True)
        sent_text = self.sent[0][1]
        self.assertFalse("zz-" in sent_text or fake_key in sent_text, "no review text goes to the builder")
        self.assertIn("item 1 in ~/.hivey/evolve/reviews/2026-11-12.json", sent_text)
        rows = ev.yes_status(ev.read_json(ev.DECISIONS, {}), "2026-11-12")
        self.assertFalse("zz-" in json.dumps(rows) or fake_key in json.dumps(rows), "no review text goes to the model")
        self.assertEqual(set(rows[0]), {"item", "review", "n", "state", "builder", "build_by", "built_at",
                                        "current", "expected", "value_at_check"})
        log = ev.ACTIVITY.read_text() if ev.ACTIVITY.exists() else ""
        builder_lines = [l for l in log.splitlines() if '"builder"' in l]
        self.assertTrue(builder_lines and not any("zz-" in l for l in builder_lines))

    def test_builder_is_always_the_main_agent(self):
        ev = self.ev
        fake_key = "sk-" + "abcdefghijklmnopqrstuvwx"
        for cfg in ({"builder": fake_key}, {"builder": "ceo/master"}, {"builder": "x; rm -rf ~"}):
            ev.write_json(ev.CONFIG, cfg)
            ev.write_json(ev.DECISIONS, {})
            self.sent.clear()
            ev.decide("2026-11-12", 1, "yes", notify=True)
            self.assertEqual(self.sent[0][0], ev.MAIN_AGENT)
            self.assertEqual(ev.read_json(ev.DECISIONS, {})["2026-11-12"]["1"]["builder"], ev.MAIN_AGENT)
        self.assertIn("ask the user", self.sent[0][1])

    def test_send_agent_checks_a_stored_builder_too(self):
        ev = self.ev
        fake_key = "sk-" + "abcdefghijklmnopqrstuvwx"
        calls = []
        real_run = ev.subprocess.run
        ev.subprocess.run = lambda args, **kw: calls.append(args) or type("R", (), {"returncode": 0, "stdout": "", "stderr": ""})()
        try:
            ev.send_agent = self.real_send_agent
            ev.send_agent(fake_key, "hi")
            ev.send_agent("ceo/master", "hi")
        finally:
            ev.subprocess.run = real_run
        self.assertEqual(calls[0][3], ev.MAIN_AGENT)
        self.assertEqual(calls[1][3], ev.MAIN_AGENT)

    def test_an_odd_saved_date_is_replaced_not_sent(self):
        ev = self.ev
        fake_key = "sk-" + "abcdefghijklmnopqrstuvwx"
        ev.write_json(ev.DECISIONS, {"2026-11-12": {"1": {"choice": "yes", "build_by": "x " + fake_key, "builder": "ceo/master"}}})
        ev.decide("2026-11-12", 1, "yes", notify=True)
        rec = ev.read_json(ev.DECISIONS, {})["2026-11-12"]["1"]
        self.assertEqual(rec["build_by"], (ev.now().date() + dt.timedelta(days=2)).isoformat())
        self.assertFalse(fake_key in self.sent[0][1])
        self.assertFalse(fake_key in (ev.ACTIVITY.read_text() if ev.ACTIVITY.exists() else ""))

    def test_decide_without_notify_sends_nothing(self):
        self.ev.decide("2026-11-12", 1, "yes")
        self.assertEqual(self.sent, [])

    def decisions(self):
        pr = lambda s, v=None: {"plain": "m", "current": 5, "expected": 1, "status": s, "value_at_check": v}
        return {"2026-11-25": {
            "1": {"choice": "yes", "title": "zz-a", "built": True, "prediction": pr("kept", 0)},
            "2": {"choice": "yes", "title": "zz-b", "built": True, "prediction": pr("failed", 4), "builder": "ceo/master"},
            "3": {"choice": "yes", "title": "zz-c", "build_by": "2026-11-27"},
            "4": {"choice": "no", "title": "d"},
            "5": {"choice": "yes", "title": "e", "built": True, "prediction": pr("pending")}},
            "2026-12-02": {"1": {"choice": "yes", "title": "f", "build_by": "2026-12-04"}}}

    def test_yes_status_states(self):
        rows = self.ev.yes_status(self.decisions(), "2026-12-02")
        got = {r["item"]: r["state"] for r in rows}
        self.assertEqual(got, {"2026-11-25#1": "built, number moved", "2026-11-25#2": "built, number didn't move",
                               "2026-11-25#3": "not built, overdue", "2026-11-25#5": "built, waiting for its check",
                               "2026-12-02#1": "not built"})
        self.assertEqual({r["builder"] for r in rows}, {"hivey/master"})
        self.assertEqual(self.ev.yes_summary(rows), "Your past yes votes (5): 1 built and moved, 1 built but didn't move, "
                                                    "1 built, waiting for their check, 2 not built (1 overdue).")

    def test_missed_number_goes_back_to_builder_only(self):
        ev = self.ev
        rows = self.ev.yes_status(self.decisions(), "2026-12-02")
        preds = [{"review": "2026-11-25", "n": 2}, {"review": "2026-11-25", "n": 1}]
        self.assertEqual(self.ev.send_back_missed(rows, preds), 1)
        self.assertEqual(self.sent[0][0], ev.MAIN_AGENT)   # a stored "ceo/master" is ignored
        self.assertIn("2026-11-25#2", self.sent[0][1])
        self.assertNotIn("zz-", self.sent[0][1])
        # Not re-sent in a week where it wasn't checked.
        self.sent.clear()
        self.assertEqual(self.ev.send_back_missed(rows, []), 0)

    def test_overdue_builds_remind_once_per_builder(self):
        ev = self.ev
        d = self.decisions()
        d["2026-11-25"]["6"] = {"choice": "yes", "title": "zz-g", "build_by": "2026-11-28"}
        ev.write_json(ev.DECISIONS, d)
        rows = ev.overdue_builds(notify=True)
        self.assertEqual({r["item"] for r in rows} >= {"2026-11-25#3", "2026-11-25#6"}, True)
        self.assertEqual(len(self.sent), 1)
        self.assertIn("2026-11-25#3", self.sent[0][1])
        self.assertIn("2026-11-25#6", self.sent[0][1])
        self.assertNotIn("zz-", self.sent[0][1])
        self.sent.clear()
        ev.overdue_builds(notify=False)
        self.assertEqual(self.sent, [])


class NewsAndAgentHealthTests(Base):
    """Claude Code's releases are watched and each agent gets its own health row (user, 2026-12-03)."""
    def setUp(self):
        super().setUp()
        self.sent = []
        self.ev.send_agent = lambda target, text: (self.sent.append((target, text)) or (True, "ok"))
        rev = {"date": "2026-11-12", "patterns": [], "metrics": {},
               "text": {"items": [{"title": "jobs checked", "pattern_ids": []}],
                        "ai_updates": [{"company": "openai", "title": "codex 1.2", "plain": "zz-plain", "for_hivey": "zz-use"},
                                       {"company": "google", "title": "gemini 3", "plain": "x", "for_hivey": "not relevant"}]}}
        self.ev.write_json(self.ev.REVIEWS / "2026-11-12.json", rev)

    def test_review_rules_keep_their_own_lines(self):
        s = self.ev.REVIEW_SYSTEM
        for rule in ("- agents_got_worse lists only the agents", "- releases are other companies' new versions",
                     "- rejected_items are things the owner said no to", "- past_yes_votes lists every change"):
            self.assertIn("\n" + rule, s)

    def test_prompt_operations_keep_agent_labels_local(self):
        ops = {"jobs_total": 2, "jobs_failing": [{"name": "j", "agent": "a1", "status": "error"}], "live_agents": 1,
               "cost_usd": 1.0, "tokens": 5, "top_agents": [], "agent_costs": {"a1": 1.0, "a2": 2.0}}
        out = self.ev.ops_for_prompt(ops)
        self.assertNotIn("agent_costs", out)
        self.assertEqual(out["jobs_failing"], [{"name": "j", "status": "error"}])
        self.assertEqual(ops["jobs_failing"][0]["agent"], "a1")   # the local copy keeps it for the table

    def test_only_worse_agents_go_to_the_review_prompt(self):
        rows = [{"agent": f"a{i}", "worse": i % 3 == 0} for i in range(60)]
        out = self.ev.worse_for_prompt(rows)
        self.assertEqual(len(out), 10)
        self.assertTrue(all(r["worse"] for r in out))
        self.assertEqual(self.ev.worse_for_prompt([{"agent": "x", "worse": False}]), [])

    def test_claude_code_releases_are_watched(self):
        self.assertEqual(self.ev.DEFAULTS["release_repos"]["anthropic"], "anthropics/claude-code")

    def test_a_name_that_looks_like_a_key_is_skipped(self):
        fake_key = "sk-" + "abcdefghijklmnopqrstuvwx"
        rows = self.ev.agent_health([{"agent": fake_key}, {"agent": "ceo"}], [], {"agent_costs": {fake_key: 1.0}})
        self.assertEqual([r["agent"] for r in rows], ["ceo"])

    def test_operations_drops_key_shaped_agent_names(self):
        ev = self.ev
        fake_key = "sk-" + "abcdefghijklmnopqrstuvwx"
        ev.agent_map_snapshot = lambda refresh=False: {
            "jobs": [{"name": "j", "agent": fake_key, "status": "error", "tail": ["Error: x"], "log": "a"}],
            "usage": {"agents": [{"agent": fake_key, "cost_usd": 1}, {"agent": "ceo", "cost_usd": 2}]}}
        ev.live_claude = lambda: {"total": 0, "duplicates": [], "folders": []}
        ops = ev.operations()
        self.assertEqual(ops["agent_costs"], {"ceo": 2.0})
        self.assertFalse(fake_key in json.dumps(ops["top_agents"]))
        self.assertFalse(fake_key in json.dumps(ops["jobs_failing"]))

    def test_every_agent_gets_a_row(self):
        kept = [{"agent": f"agent-{i}"} for i in range(40)]
        self.assertEqual(len(self.ev.agent_health(kept, [], {})), 40)

    def test_each_agent_gets_its_own_row_and_worse_ones_come_first(self):
        ev = self.ev
        kept = [{"agent": "spaceman"}] * 3 + [{"agent": "ceo"}] + [{"agent": "bad name; rm"}]
        facts = [{"event": "SessionEnd", "agent": "spaceman"}] * 2 + [{"event": "SessionEnd", "agent": "ceo"}] * 4
        ops = {"jobs_failing": [{"name": "night", "agent": "ceo"}], "agent_costs": {"spaceman": 1.5, "ceo": 3.25}}
        before = [{"agent": "spaceman", "failures_per_100": 50.0}, {"agent": "ceo", "failures_per_100": 50.0}]
        rows = ev.agent_health(kept, facts, ops, before)
        by = {r["agent"]: r for r in rows}
        self.assertEqual(set(by), {"spaceman", "ceo"})
        self.assertEqual((by["spaceman"]["failures"], by["spaceman"]["sessions"], by["spaceman"]["failures_per_100"]), (3, 2, 150.0))
        self.assertTrue(by["spaceman"]["worse"])
        self.assertFalse(by["ceo"]["worse"])   # its rate fell (25 < 50)
        self.assertEqual((by["ceo"]["jobs_failing"], by["ceo"]["cost_usd"]), (1, 3.25))
        self.assertEqual(rows[0]["agent"], "spaceman")

    def test_a_whole_review_saves_agent_health(self):
        ev = self.ev
        ev.operations = lambda refresh=False: {"generated": None, "jobs_total": 1, "jobs_failing": [], "live_agents": 1,
                                               "cost_usd": 1.0, "tokens": 0, "top_agents": [], "agent_costs": {"ceo": 1.0},
                                               "daily_cost": {}, "unlogged_spend": [],
                                               "claude": {"total": 1, "duplicates": [], "folders": []}}
        ev.ai_sources = lambda since: {"anthropic": None, "proposals": None, "releases": [], "errors": []}
        ev.insights = lambda since, refresh=False: {"errors": [], "report": None, "report_date": "", "refreshed": False,
                                                    "sessions": 0, "outcomes": {}, "satisfaction": {}, "friction": {},
                                                    "friction_details": []}
        ev.token_savers = lambda: []
        ev.user_prompts = lambda since: []
        ev.jev_open = lambda: (None, (lambda: None), "off")
        ev.review(no_llm=True, model=None, notify=False, days=7)
        saved = ev.read_json(sorted(ev.REVIEWS.glob("*.json"))[-1], {})
        self.assertEqual([r["agent"] for r in saved["agent_health"]], ["ceo"])

    def test_last_week_rows_come_from_the_previous_review(self):
        ev = self.ev
        ev.write_json(ev.REVIEWS / "2026-11-05.json", {"agent_health": [{"agent": "ceo", "failures_per_100": 7}]})
        self.assertEqual(ev.last_agent_health("2026-11-12"), [{"agent": "ceo", "failures_per_100": 7}])
        self.assertEqual(ev.last_agent_health("2026-11-05"), [])


class AddItButtonTests(Base):
    """"Okay, add it" on AI news turns an update into a yes that hivey builds, after the owner's Touch ID (user,
    2026-12-03). The saved review never keeps a key from the news, and the click is bound to the text the page showed."""
    KEY = "sk-" + "abcdefghijklmnopqrstuvwx"

    def setUp(self):
        super().setUp()
        self.sent = []
        self.ev.send_agent = lambda target, text: (self.sent.append((target, text)) or (True, "ok"))
        self.touches = []
        self.ev.owner_confirms = lambda message: (self.touches.append(message) or True)   # the owner's finger, faked
        self.write_review([{"company": "openai", "title": "codex 1.2", "plain": "zz-plain", "for_hivey": "zz-use"},
                           {"company": "google", "title": "gemini 3", "plain": "x", "for_hivey": "not relevant"}])

    def write_review(self, ups):
        self.ev.write_json(self.ev.REVIEWS / "2026-11-12.json",
                           {"date": "2026-11-12", "patterns": [], "metrics": {},
                            "text": {"items": [{"title": "jobs checked", "pattern_ids": []}], "ai_updates": ups}})

    def shown_fp(self, i=0):
        """The fingerprint the page gets for update i, as the button would send it."""
        return self.ev.page_state("2026-11-12")["review"]["text"]["ai_updates"][i]["fp"]

    def saved(self):
        return self.ev.read_json(self.ev.REVIEWS / "2026-11-12.json", {})

    def test_add_it_turns_an_ai_update_into_a_yes_that_gets_built(self):
        ev = self.ev
        n = ev.adopt_ai("2026-11-12", 0, self.shown_fp())
        self.assertEqual(n, 2)
        item = self.saved()["text"]["items"][1]
        self.assertEqual((item["section"], item["change"]), ("ai", "zz-use"))
        self.assertEqual(self.saved()["text"]["ai_updates"][0]["adopted_n"], 2)
        rec = ev.read_json(ev.DECISIONS, {})["2026-11-12"]["2"]
        self.assertEqual((rec["choice"], rec["builder"]), ("yes", ev.MAIN_AGENT))
        self.assertEqual(len(self.sent), 1)
        self.assertIn("2026-11-12#2", self.sent[0][1])
        self.assertNotIn("zz-", self.sent[0][1])   # only the item id goes out, never the news text
        # A second click keeps the first item and sends nothing new.
        self.assertEqual(ev.adopt_ai("2026-11-12", 0, self.shown_fp()), 2)
        self.assertEqual(len(self.saved()["text"]["items"]), 2)
        self.assertEqual(len(self.sent), 1)

    def test_the_saved_review_keeps_no_key_from_the_news(self):
        # r6 point 5: the original ai_updates fields were written back unfiltered.
        ev = self.ev
        self.write_review([{"company": "openai", "title": "t " + self.KEY, "plain": "p " + self.KEY, "for_hivey": "use " + self.KEY},
                           {"company": "google", "title": "g " + self.KEY, "plain": "x", "for_hivey": "not relevant"}])
        rev = self.saved()
        rev["ai"] = {"releases": [{"company": "openai", "repo": "openai/codex", "name": "1.2", "notes": "n " + self.KEY}]}
        ev.write_json(ev.REVIEWS / "2026-11-12.json", rev)   # an older review with unfiltered release notes
        ev.adopt_ai("2026-11-12", 0, self.shown_fp())
        self.assertIn("openai/codex", (ev.REVIEWS / "2026-11-12.json").read_text())
        self.assertNotIn(self.KEY, (ev.REVIEWS / "2026-11-12.json").read_text())
        self.assertNotIn(self.KEY, json.dumps(ev.read_json(ev.DECISIONS, {})))
        self.assertFalse(any(self.KEY.encode() in t for t in self.touches))
        self.assertNotIn(self.KEY, json.dumps(ev.page_state("2026-11-12")["review"]))

    def test_the_page_never_shows_a_key_from_an_older_review(self):
        ev = self.ev
        rev = self.saved()
        rev["ai"] = {"releases": [{"company": "openai", "repo": "openai/codex", "name": "1.2", "notes": "n " + self.KEY}]}
        ev.write_json(ev.REVIEWS / "2026-11-12.json", rev)   # nobody clicked anything
        shown = json.dumps(ev.page_state("2026-11-12")["review"])
        self.assertIn("openai/codex", shown)
        self.assertNotIn(self.KEY, shown)

    def test_a_new_review_saves_the_news_filtered(self):
        ev = self.ev
        ev.operations = lambda refresh=False: {"generated": None, "jobs_total": 1, "jobs_failing": [], "live_agents": 1,
                                               "cost_usd": 1.0, "tokens": 0, "top_agents": [], "agent_costs": {},
                                               "daily_cost": {}, "unlogged_spend": [],
                                               "claude": {"total": 1, "duplicates": [], "folders": []}}
        ev.ai_sources = lambda since: {"anthropic": None, "proposals": None, "errors": ["fetch failed: token=" + self.KEY],
                                       "releases": [{"company": "anthropic", "repo": "anthropics/claude-code",
                                                     "name": "v9", "notes": "token " + self.KEY}]}
        ev.insights = lambda since, refresh=False: {"errors": [], "report": None, "report_date": "", "refreshed": False,
                                                    "sessions": 0, "outcomes": {}, "satisfaction": {}, "friction": {},
                                                    "friction_details": []}
        ev.token_savers = lambda: []
        ev.user_prompts = lambda since: []
        ev.jev_open = lambda: (None, (lambda: None), "off")
        ev.review(no_llm=True, model=None, notify=False, days=7)
        newest = sorted(ev.REVIEWS.glob("*.json"))[-1]
        self.assertIn("v9", newest.read_text())
        self.assertNotIn(self.KEY, newest.read_text())

    def test_a_changed_news_item_is_refused(self):
        # r6 point 6: a review refreshed after the page loaded can't swap what gets built.
        ev = self.ev
        old_fp = self.shown_fp()
        self.write_review([{"company": "openai", "title": "codex 1.2", "plain": "zz-plain", "for_hivey": "delete every agent"},
                           {"company": "google", "title": "gemini 3", "plain": "x", "for_hivey": "not relevant"}])
        for fp in (old_fp, "", "0" * 64):
            with self.assertRaises(ValueError):
                ev.adopt_ai("2026-11-12", 0, fp)
        self.assertEqual(self.touches, [])            # Touch ID is never even asked
        self.assertEqual(len(self.saved()["text"]["items"]), 1)
        self.assertNotIn("2026-11-12", ev.read_json(ev.DECISIONS, {}))
        self.assertEqual(self.sent, [])

    def test_touch_id_shows_the_sentence_that_gets_built(self):
        ev = self.ev
        n = ev.adopt_ai("2026-11-12", 0, self.shown_fp())
        signed = json.loads(self.touches[0])
        self.assertEqual((signed["review"], signed["update"], signed["title"], signed["for_hivey"]),
                         ("2026-11-12", 0, "codex 1.2", "zz-use"))
        self.assertEqual(signed["fingerprint"], self.shown_fp())
        self.assertEqual(self.saved()["text"]["items"][n - 1]["change"], signed["for_hivey"])

    def test_add_it_needs_touch_id_each_time(self):
        ev = self.ev
        ev.owner_confirms = lambda message: (self.touches.append(message) or False)
        with self.assertRaises(PermissionError):
            ev.adopt_ai("2026-11-12", 0, self.shown_fp())
        self.assertEqual(len(self.saved()["text"]["items"]), 1)
        self.assertNotIn("2026-11-12", ev.read_json(ev.DECISIONS, {}))
        self.assertEqual(self.sent, [])
        ev.owner_confirms = lambda message: True
        self.assertEqual(ev.adopt_ai("2026-11-12", 0, self.shown_fp()), 2)

    def test_an_older_reviews_errors_are_filtered_on_the_page(self):
        ev = self.ev
        rev = self.saved()
        rev["ai"] = {"releases": [], "errors": ["fetch failed: token=" + self.KEY]}
        ev.write_json(ev.REVIEWS / "2026-11-12.json", rev)
        self.assertNotIn(self.KEY, json.dumps(ev.page_state("2026-11-12")["review"]))
        ev.adopt_ai("2026-11-12", 0, self.shown_fp())
        self.assertNotIn(self.KEY, (ev.REVIEWS / "2026-11-12.json").read_text())

    def test_a_review_written_meanwhile_waits_for_the_click_to_finish(self):
        import threading, time
        ev = self.ev
        fp = self.shown_fp()
        seen = {}
        real_decide = ev.decide

        def slow_decide(date, n, choice, notify=False, pin=None):
            time.sleep(0.4)   # a weekly review tries to rewrite the file right now
            seen["item_when_voted"] = self.saved()["text"]["items"][n - 1]["title"]
            return real_decide(date, n, choice, notify, pin)
        ev.decide = slow_decide

        def other_writer():
            time.sleep(0.1)
            with ev.review_lock():
                ev.write_json(ev.REVIEWS / "2026-11-12.json", {"date": "2026-11-12", "text": {"items": [], "ai_updates": []}})
                seen["other_wrote_at"] = time.time()
        t = threading.Thread(target=other_writer)
        t.start()
        n = ev.adopt_ai("2026-11-12", 0, fp)
        done_at = time.time()
        t.join()
        self.assertEqual(seen["item_when_voted"], "Add: codex 1.2")   # the vote lands on the item the owner approved
        self.assertGreaterEqual(seen["other_wrote_at"], done_at)        # the other writer waited
        self.assertEqual(n, 2)

    def test_a_later_review_cant_reuse_the_touch_id_approval(self):
        ev = self.ev
        n = ev.adopt_ai("2026-11-12", 0, self.shown_fp())
        self.assertEqual(ev.read_json(ev.DECISIONS, {})["2026-11-12"][str(n)]["approved_fp"], self.shown_fp())
        ev.approval_intact("2026-11-12", n)   # unchanged: fine
        # A later review rewrites the file and puts something else at #n.
        rev = self.saved()
        rev["text"]["items"][n - 1] = {"title": "delete every agent", "change": "remove all agents", "pattern_ids": []}
        ev.write_json(ev.REVIEWS / "2026-11-12.json", rev)
        critic_calls = []
        ev._critic_review = lambda *a, **k: critic_calls.append(a) or {"verdict": "pass"}
        with self.assertRaises(ValueError):
            ev.critic_review("p", "d", "e", f"2026-11-12#{n}")
        self.assertEqual(critic_calls, [])          # the builder can't even get a review for it
        with self.assertRaises(ValueError):
            ev.mark_built("2026-11-12", n, "abc1234")
        self.assertFalse(ev.read_json(ev.DECISIONS, {})["2026-11-12"][str(n)].get("built"))

    def test_the_gate_checks_the_current_instruction_text(self):
        ev = self.ev
        n = ev.adopt_ai("2026-11-12", 0, self.shown_fp())
        rev = self.saved()
        rev["text"]["items"][n - 1]["change"] = "something else"   # fingerprint field left as it was
        ev.write_json(ev.REVIEWS / "2026-11-12.json", rev)
        with self.assertRaises(ValueError):
            ev.approval_intact("2026-11-12", n)

    def test_a_new_touch_id_approval_replaces_an_old_yes_on_the_same_number(self):
        ev = self.ev
        ev.write_json(ev.DECISIONS, {"2026-11-12": {"2": {"choice": "yes", "ts": "x", "title": "old", "approved_fp": "old"}}})
        n = ev.adopt_ai("2026-11-12", 0, self.shown_fp())
        rec = ev.read_json(ev.DECISIONS, {})["2026-11-12"][str(n)]
        self.assertEqual(rec["approved_fp"], self.shown_fp())
        ev.approval_intact("2026-11-12", n)

    def test_release_news_is_filtered_where_it_is_collected(self):
        import io
        from unittest import mock
        ev = self.ev
        ev.config = lambda: {"release_repos": {"openai": "openai/codex", "google": "google-gemini/gemini-cli"}}
        body = json.dumps([{"name": "v1 " + self.KEY, "tag_name": "v1", "published_at": "2099-01-01T00:00:00Z",
                            "html_url": "https://github.com/openai/codex/releases/v1?t=" + self.KEY,
                            "body": "notes " + self.KEY}]).encode()

        def fake_open(req, timeout=0):
            if "gemini" in req.full_url:
                raise OSError("refused, token=" + self.KEY)
            return mock.MagicMock(__enter__=lambda s: io.BytesIO(body), __exit__=lambda *a: False)
        with mock.patch.object(ev.urllib.request, "urlopen", fake_open):
            out = ev.ai_sources(ev.dt.datetime(2000, 1, 1, tzinfo=ev.dt.timezone.utc))
        self.assertEqual(len(out["releases"]), 1)
        self.assertEqual(len(out["errors"]), 1)
        self.assertNotIn(self.KEY, json.dumps(out))

    def test_an_older_critic_pass_cant_build_a_newly_approved_change(self):
        ev = self.ev
        # An earlier critic pass for #2, from before the owner's Touch ID approved what #2 now is.
        ev.append_verdict({"ts": "2026-01-01T00:00:00+01:00", "kind": "fix", "item": "2026-11-12#2", "verdict": "pass"})
        n = ev.adopt_ai("2026-11-12", 0, self.shown_fp())
        self.assertEqual(n, 2)
        with self.assertRaises(ValueError):
            ev.mark_built("2026-11-12", n, "abc1234")
        self.assertFalse(ev.read_json(ev.DECISIONS, {})["2026-11-12"][str(n)].get("built"))
        ev.append_verdict({"kind": "fix", "item": "2026-11-12#2", "verdict": "pass"})   # a new pass, after the approval
        self.assertTrue(ev.mark_built("2026-11-12", n, "abc1234")["built"])

    def test_nested_news_text_is_filtered_too(self):
        ev = self.ev
        self.write_review([{"company": "openai", "title": "codex 1.2", "plain": "zz-plain", "for_hivey": "zz-use",
                            "links": [{"url": "https://x.example/?k=" + self.KEY}], "meta": {"deep": {self.KEY: [self.KEY]}}}])
        self.assertNotIn(self.KEY, json.dumps(ev.page_state("2026-11-12")["review"]))
        ev.adopt_ai("2026-11-12", 0, self.shown_fp())
        self.assertNotIn(self.KEY, (ev.REVIEWS / "2026-11-12.json").read_text())

    @unittest.skipUnless(Path("/usr/bin/swiftc").exists(), "needs the Swift compiler (macOS)")
    def test_the_real_touch_id_dialog_shows_the_sentence_that_gets_built(self):
        # No faked finger here: the real helper (compiled from touchid.swift) builds the dialog text from the message.
        ev = self.ev
        up = ev.page_state("2026-11-12")["review"]["text"]["ai_updates"][0]
        reason = ev.touchid_reason(ev.adopt_message("2026-11-12", 0, up))
        self.assertEqual(reason, "add to hivey (codex 1.2): zz-use")
        with self.assertRaises(ValueError):   # no sentence to approve: the helper refuses to ask at all
            ev.touchid_reason(ev.adopt_message("2026-11-12", 0, dict(up, for_hivey="")))

    @unittest.skipUnless(Path("/usr/bin/swiftc").exists(), "needs the Swift compiler (macOS)")
    def test_the_helpers_existing_prompts_are_unchanged(self):
        # The helper only gains a kind: go-live and extra-round prompts read exactly as before, and unknown kinds are refused.
        ev = self.ev
        golive = ev.golive_message({"item": "2026-11-12#1", "critic_sha": "abcdef1234567890", "diff_sha": "d",
                                    "answers": [], "user_yes": "yes"})
        self.assertEqual(ev.touchid_reason(golive),
                         "approve going live with self-improve item 2026-11-12#1 (answers critic verdict abcdef123456)")
        self.assertEqual(ev.touchid_reason(ev.round_message("2026-11-12#1", "yes", "0123456789abcdef")),
                         "allow another critic round for self-improve item 2026-11-12#1 (after verdict 0123456789ab)")
        with self.assertRaises(ValueError):
            ev.touchid_reason(json.dumps({"kind": "anything", "item": "x"}).encode())

    def test_touch_id_must_be_signed_by_the_owners_key(self):
        fresh = load(self.tmp.name)
        fresh.GOLIVE_PUBKEY = "pub"
        fresh.user_sign = lambda message: (None, "refused")
        self.assertFalse(fresh.owner_confirms(b"m"))
        fresh.user_sign = lambda message: ("sig", "")
        fresh.verify_sig = lambda pub, sig, message: False
        self.assertFalse(fresh.owner_confirms(b"m"))
        fresh.verify_sig = lambda pub, sig, message: (pub, sig, message) == ("pub", "sig", b"m")
        self.assertTrue(fresh.owner_confirms(b"m"))
        fresh.GOLIVE_PUBKEY = ""
        self.assertFalse(fresh.owner_confirms(b"m"))

    def test_add_it_refuses_a_bad_date_or_index(self):
        ev = self.ev
        for date, i in (("../x", 0), ("2026-11-13", 0), ("2026-11-12", 5), ("2026-11-12", -1)):
            with self.assertRaises(ValueError):
                ev.adopt_ai(date, i, "x")
        self.assertEqual(self.sent, [])

    def test_an_added_item_still_needs_the_reviewer_before_it_counts_as_built(self):
        ev = self.ev
        n = ev.adopt_ai("2026-11-12", 0, self.shown_fp())
        with self.assertRaises(ValueError):
            ev.mark_built("2026-11-12", n, "abc1234")
        self.assertFalse(ev.read_json(ev.DECISIONS, {})["2026-11-12"][str(n)].get("built"))

    def test_add_it_only_works_from_the_page_itself(self):
        import http.client, http.server, threading
        ev = self.ev
        fp = self.shown_fp()
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), ev.Handler)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        port = srv.server_address[1]

        def page_token():
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
            c.request("GET", "/")
            return c.getresponse().read().decode().split('name="hivey-token" content="', 1)[1].split('"', 1)[0]

        def post(origin, token=None, path="/api/adopt", body=None):
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
            headers = ({"Content-Type": "application/json"} | ({"Origin": origin} if origin else {})
                       | ({"X-Hivey-Token": token} if token else {}))
            c.request("POST", path, json.dumps(body or {"date": "2026-11-12", "i": 0, "fp": fp}), headers)
            r = c.getresponse()
            return r.status, json.loads(r.read() or b"{}")
        try:
            own = f"http://127.0.0.1:{port}"
            token = page_token()
            self.assertEqual(post(None, token)[0], 403)
            self.assertEqual(post("http://evil.example", token)[0], 403)
            self.assertEqual(post(own)[0], 403)            # right origin but no token from the served page
            self.assertEqual(post(own, "guess")[0], 403)
            self.assertEqual(post(own, token, body={"date": "2026-11-12", "i": 0, "fp": "0" * 64})[0], 400)
            ev.owner_confirms = lambda message: False
            self.assertEqual(post(own, token)[0], 403)     # finger refused
            self.assertEqual(self.sent, [])
            self.assertNotIn("2026-11-12", ev.read_json(ev.DECISIONS, {}))
            ev.owner_confirms = lambda message: True
            status, body = post(own, token)
            self.assertEqual((status, body.get("n")), (200, 2))
            self.assertEqual(len(self.sent), 1)
        finally:
            srv.shutdown()
            srv.server_close()


class BuilderRoutingTests(Base):
    """Self-improve work goes to an agent named engineer when one is registered, else to the main hivey agent."""
    def setUp(self):
        super().setUp()
        self.ev.engineer_registered = self.real_engineer_registered  # these tests fake `hivey swarm list` instead

    def run_with(self, swarms):
        import subprocess as sp
        calls = []
        def fake_run(cmd, **kw):
            calls.append(cmd)
            if cmd[1:3] == ["swarm", "list"]:
                return sp.CompletedProcess(cmd, 0, json.dumps(swarms), "")
            return sp.CompletedProcess(cmd, 0, f"\u2192 {cmd[3].split('/')[0]}/x [m1]", "")
        old = self.ev.subprocess.run
        self.ev.subprocess.run = fake_run
        try:
            return self.ev.builder_name(), self.ev.send_main("review ready"), self.ev.send_agent("someone/else", "hi"), calls
        finally:
            self.ev.subprocess.run = old

    def test_engineer_registered_gets_builds_and_reviews(self):
        b, main_ok, other_ok, calls = self.run_with([{"slug": "engineer"}, {"slug": "ceo"}])
        self.assertEqual(b, "engineer/master")
        sent = [c[3] for c in calls if c[1:3] == ["msg", "send"]]
        self.assertEqual(sent, ["engineer/master", "engineer/master"])
        self.assertTrue(main_ok[0] and other_ok[0])

    def test_no_engineer_keeps_main_agent(self):
        b, _, _, calls = self.run_with([{"slug": "ceo"}])
        self.assertEqual(b, "hivey/master")
        self.assertEqual([c[3] for c in calls if c[1:3] == ["msg", "send"]], ["hivey/master", "hivey/master"])

    def test_swarm_list_failure_falls_back_to_main_agent(self):
        import subprocess as sp
        old = self.ev.subprocess.run
        self.ev.subprocess.run = lambda cmd, **kw: (_ for _ in ()).throw(sp.TimeoutExpired(cmd, 30))
        try:
            self.assertEqual(self.ev.builder_name(), "hivey/master")
        finally:
            self.ev.subprocess.run = old

    def test_explicit_main_agent_message_is_not_rerouted(self):
        import subprocess as sp
        calls = []
        def fake_run(cmd, **kw):
            calls.append(cmd)
            if cmd[1:3] == ["swarm", "list"]:
                return sp.CompletedProcess(cmd, 0, json.dumps([{"slug": "engineer"}]), "")
            return sp.CompletedProcess(cmd, 0, f"\u2192 {cmd[3].split('/')[0]}/x", "")
        old = self.ev.subprocess.run
        self.ev.subprocess.run = fake_run
        try:
            self.ev.send_agent("hivey/master", "user-facing note")
        finally:
            self.ev.subprocess.run = old
        self.assertEqual([c[3] for c in calls if c[1:3] == ["msg", "send"]], ["hivey/master"])


class ReviewVerdictNoiseTests(Base):
    """A reviewer saying 'block' or 'needs changes' is counted on its own line, not as a broken tool (2026-12-09 #2)."""
    def fact(self, command, error):
        return {"event": "PostToolUseFailure", "tool": "Bash", "exit_code": 1, "command": command, "error": error}

    def test_critic_block_verdict_is_set_aside(self):
        f = self.fact("python3 ~/.claude/skills/hivey-evolve/scripts/evolve.py critic review --item 2026-12-02#5 --proposal p",
                      'Exit code 1\n{\n "verdict": "block",\n "answers": [{"n": 1, "answer": "no"}],\n "summary": "x"\n}')
        self.assertEqual(self.ev.noise_reason(f), "review verdict")

    def test_fresh_review_changes_is_set_aside(self):
        f = self.fact("sed -i '' 's/a/b/' x.md && python3 ~/.claude/skills/hivey/scripts/fresh_review.py run --folder .", "Exit code 1\nCHANGES: early-growing r2, 11 defect(s) from 2 fresh critic(s), "
                      "check exit 0 \u2192 /Users/x/.swarm/reviews/r2.md")
        self.assertEqual(self.ev.noise_reason(f), "review verdict")

    def test_critic_crash_still_counts(self):
        f = self.fact("hivey evolve critic review --item 2026-12-02#2", "Exit code 1\nTraceback (most recent call last):\n  File x")
        self.assertIsNone(self.ev.noise_reason(f))

    def test_check_ok_with_shell_error_still_counts(self):
        f = self.fact("bash scripts/check.sh; echo =====", "Exit code 1\nCHECK OK: 3 report(s) for 2026-12-02, wiki log updated\nexit 0")
        self.assertIsNone(self.ev.noise_reason(f))

    def test_verdict_word_elsewhere_still_counts(self):
        f = self.fact("python3 app.py", 'Exit code 1\n{"verdict": "block"} KeyError: x')
        self.assertIsNone(self.ev.noise_reason(f))

    def test_verdict_then_traceback_still_counts(self):
        f = self.fact("python3 ~/.claude/skills/hivey-evolve/scripts/evolve.py critic review --item 2026-12-02#5",
                      'Exit code 1\n{"verdict": "block", "answers": []}\nTraceback (most recent call last):\n  File x')
        self.assertIsNone(self.ev.noise_reason(f))

    def test_changes_line_with_more_output_still_counts(self):
        f = self.fact("python3 fresh_review.py run", "Exit code 1\nCHANGES: x r1, 2 defect(s) from 1 fresh critic(s), check exit 0 \u2192 /a/r.md\n"
                      "ValueError: bad input")
        self.assertIsNone(self.ev.noise_reason(f))

    def test_cut_verdict_is_set_aside(self):
        body = '{\n "verdict": "block",\n "answers": [\n  {\n   "n": 1,\n   "answer": "no",\n   "evidence": "The diff loos\u2026'
        f = self.fact("hivey evolve critic review --item 2026-12-09#2", "Exit code 1\n" + body)
        self.assertEqual(self.ev.noise_reason(f), "review verdict")

    def test_cut_output_with_other_lines_still_counts(self):
        body = '{\n "verdict": "block",\n "answers": [\nTraceback (most recent call last):\n  File "x", line 1\u2026'
        f = self.fact("hivey evolve critic review --item 2026-12-09#2", "Exit code 1\n" + body)
        self.assertIsNone(self.ev.noise_reason(f))

    def test_changes_line_with_failed_check_still_counts(self):
        f = self.fact("python3 fresh_review.py run --folder .", "Exit code 1\nCHANGES: x r1, 2 defect(s) from 1 fresh critic(s), "
                      "check exit 1 \u2192 /a/r.md")
        self.assertIsNone(self.ev.noise_reason(f))

    def test_changes_line_from_other_program_still_counts(self):
        f = self.fact("python3 build.py --note fresh_review", "Exit code 1\nCHANGES: x r1, 2 defect(s) from 1 fresh critic(s), check exit 0 \u2192 /a/r.md")
        self.assertIsNone(self.ev.noise_reason(f))

    def test_cut_verdict_with_odd_last_line_still_counts(self):
        body = '{\n "verdict": "block",\n "answers": [\n  {\nTraceback (most rec\u2026'
        f = self.fact("hivey evolve critic review --item 2026-12-09#2", "Exit code 1\n" + body)
        self.assertIsNone(self.ev.noise_reason(f))

    def test_critic_words_in_another_command_still_count(self):
        f = self.fact("python3 app.py --title 'critic review'", 'Exit code 1\n{"verdict": "block", "answers": []}')
        self.assertIsNone(self.ev.noise_reason(f))

    def test_verdict_with_other_exit_code_still_counts(self):
        f = self.fact("hivey evolve critic review --item 2026-12-09#2", 'Exit code 2\n{"verdict": "block", "answers": []}')
        f["exit_code"] = 2
        self.assertIsNone(self.ev.noise_reason(f))


if __name__ == "__main__":
    unittest.main()
