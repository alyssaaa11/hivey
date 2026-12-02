"""Tests for the hivey Slack relay: python3 -m unittest plugins/slack-relay/test_relay.py"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import relay  # noqa: E402

# Never the real ~/.hivey (its quiet mode, its held posts)
os.environ["HIVEY_HOME"] = tempfile.mkdtemp()

MANIFEST = {
    "slug": "ideas",
    "coordinator": "ideas-coordinator",
    "agents": {"scout": {"herdr_name": "ideas-scout"}, "critic": {"herdr_name": "ideas-critic"}},
}


class EchoGuards(unittest.TestCase):
    def test_recognizes_the_relays_own_posts(self):
        roles = relay.roster(MANIFEST)
        mirror = relay.format_mirror({"from": "human", "to": "coordinator", "text": "hi"}, roles, "ideas")
        self.assertTrue(relay.is_relay_post(mirror))
        self.assertTrue(relay.is_relay_post(":bust_in_silhouette: *human → coordinator*: hi"))
        self.assertTrue(relay.is_relay_post(relay.format_catch_up(["a", "b"])))
        self.assertTrue(relay.is_relay_post(":crescent_moon: *Quiet mode ended: 13 updates while it was on*"))
        # Agent posts and people's messages still reach the bus.
        self.assertFalse(relay.is_relay_post(":fox_face: *[scout]* found 3"))
        self.assertFalse(relay.is_relay_post("@scout find 3 competitors"))
        self.assertFalse(relay.is_relay_post("*important* → read this"))

    def test_own_post_is_not_reinjected_when_its_ts_guard_is_lost(self):
        # The 2026-10-17 loop: the catch-up came back from Slack as a "human" message, was
        # mirrored, came back again, and nested ("human → coordinator: human → …").
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".swarm").mkdir()
            (root / ".swarm" / "agents.json").write_text(json.dumps(MANIFEST))
            bus = root / ".swarm" / "bus.jsonl"
            bus.write_text("")
            slack, hivey = FakeSlack(), FakeHivey(bus)
            r = relay.Relay(root, slack, hivey, "C1", "human")
            r.state["last_ts"] = "0"
            slack.inbox.append({"ts": "1.000000", "bot_id": "B1",
                                "text": ":crescent_moon: *Quiet mode ended: 3 updates while it was on*"})
            slack.inbox.append({"ts": "2.000000", "bot_id": "B1",
                                "text": ":bust_in_silhouette: *human → coordinator*: back"})
            r.step()
            self.assertEqual(hivey.sent, [])
            self.assertEqual(slack.posted, [])

    def test_a_newer_relay_takes_over(self):
        with tempfile.TemporaryDirectory() as tmp:
            pid_path = Path(tmp) / "slack_relay.pid"
            still_ours = relay.claim(pid_path)
            self.assertTrue(still_ours())
            pid_path.write_text("999999")  # another relay started for this swarm
            self.assertFalse(still_ours())


class ParseSlack(unittest.TestCase):
    def test_unaddressed_human_message_goes_to_the_master(self):
        self.assertEqual(relay.parse_slack("how is it going?", MANIFEST),
                         ("human", "how is it going?", ["coordinator"]))

    def test_mentions_broadcast_and_master_aliases(self):
        _, _, targets = relay.parse_slack("@scout and @ideas-critic please, @master fyi", MANIFEST)
        self.assertEqual(targets, ["scout", "critic", "coordinator"])
        _, _, targets = relay.parse_slack("<!here> stop", MANIFEST)
        self.assertEqual(targets, ["@all"])

    def test_agent_posts_are_never_forwarded_to_other_agents(self):
        # Agents talk to each other on the local bus; Slack is for the human only.
        sender, body, targets = relay.parse_slack("🔭 *[scout]* done @scout @critic", MANIFEST)
        self.assertEqual((sender, body, targets), ("scout", "done @scout @critic", []))
        self.assertEqual(relay.parse_slack("*[scout]* thinking", MANIFEST)[2], [])


class Mirror(unittest.TestCase):
    roles = relay.roster(MANIFEST)

    def msg(self, frm, to, **extra):
        return {"ev": "msg", "id": "m1", "from": frm, "to": to, "swarm": "ideas", "text": "t", **extra}

    def test_only_human_traffic_reaches_slack(self):
        keep = relay.should_mirror
        self.assertTrue(keep(self.msg("ideas/scout", "human"), "human", self.roles, set()))
        self.assertTrue(keep(self.msg("human", "coordinator"), "human", self.roles, set()))
        self.assertTrue(keep(self.msg("hivey", "coordinator"), "human", self.roles, set()))
        self.assertFalse(keep(self.msg("ideas/scout", "coordinator"), "human", self.roles, set()))
        self.assertFalse(keep(self.msg("ideas/coordinator", "scout"), "human", self.roles, set()))
        self.assertFalse(keep(self.msg("ideas/scout", "critic"), "human", self.roles, set()))
        self.assertFalse(keep(self.msg("ideas/scout", "human"), "off", self.roles, set()))

    def test_the_swarms_comms_slack_wins_over_the_relay_config(self):
        self.assertEqual(relay.mirror_scope({"comms": {"slack": "off"}}, "human"), "off")
        self.assertEqual(relay.mirror_scope({"comms": {"slack": "human"}}, "off"), "human")
        self.assertEqual(relay.mirror_scope({}, "off"), "off")
        self.assertEqual(relay.mirror_scope({}, "masters"), "human")
        self.assertEqual(relay.mirror_scope({"comms": {"slack": "loud"}}, "human"), "human")
        self.assertEqual(relay.mirror_scope({"comms": None}, "human"), "human")

    def test_old_scopes_are_human_only_now(self):
        for legacy in ("masters", "all"):
            self.assertEqual(relay.mirror_scope({"comms": {"slack": legacy}}, "off"), "human")

    def test_never_echoes_slack_messages_or_sender_copies(self):
        self.assertFalse(relay.should_mirror(self.msg("human", "coordinator"), "all", self.roles, {"m1"}))
        self.assertFalse(relay.should_mirror(self.msg("ideas/coordinator", "coordinator", copy=True),
                                             "all", self.roles, set()))

    def test_format(self):
        text = relay.format_mirror(self.msg("ideas/scout", "coordinator", kind="urgent"), self.roles, "ideas")
        self.assertTrue(text.endswith("*scout → coordinator* *(urgent)*: t"), text)
        other = relay.format_mirror(self.msg("ideas/coordinator", "coordinator", swarm="tonight"),
                                    self.roles, "ideas")
        self.assertIn("🧭 *coordinator → tonight/coordinator*", other)

    def test_agents_messages_to_the_human_are_plain_when_the_bot_is_known(self):
        reply = self.msg("ideas/coordinator", "human", text="all done")
        self.assertEqual(relay.format_mirror(reply, self.roles, "ideas", plain=True), "all done")
        urgent = self.msg("ideas/coordinator", "human", text="stop", kind="urgent")
        self.assertEqual(relay.format_mirror(urgent, self.roles, "ideas", plain=True), "*(urgent)* stop")
        # Without the bot id the label is the loop guard, so it stays.
        self.assertIn("*coordinator → human*", relay.format_mirror(reply, self.roles, "ideas"))
        # Every agent, in this swarm or another, is plain too.
        for msg in (self.msg("ideas/scout", "human"),
                    self.msg("tonight/coordinator", "human", swarm="tonight")):
            self.assertEqual(relay.format_mirror(msg, self.roles, "ideas", plain=True), "t")
        # The human's own messages and hivey's notices keep their label.
        for msg in (self.msg("human", "coordinator"), self.msg("hivey", "coordinator")):
            self.assertIn(" → ", relay.format_mirror(msg, self.roles, "ideas", plain=True))


class FakeSlack:
    def __init__(self):
        self.inbox, self.posted, self.next_ts = [], [], 100.0

    def history(self, channel, oldest):
        return [m for m in self.inbox if float(m["ts"]) > float(oldest)]

    def post(self, channel, text):
        self.next_ts += 1
        ts = f"{self.next_ts:.6f}"
        self.posted.append(text)
        self.inbox.append({"ts": ts, "text": text})  # our own post shows up in history
        return ts


class FakeHivey:
    def __init__(self, bus):
        self.bus, self.sent, self.n = bus, [], 0

    def send(self, target, text, sender):
        self.n += 1
        mid = f"m{self.n}"
        self.sent.append((target, text, sender))
        frm = "human" if sender == "human" else f"ideas/{sender}"
        with open(self.bus, "a") as f:
            f.write(json.dumps({"ev": "msg", "id": mid, "from": frm, "to": target, "swarm": "ideas",
                                "text": text}) + "\n")
        return [mid]


class RoundTrip(unittest.TestCase):
    def test_slack_to_bus_to_slack_without_echo(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".swarm").mkdir()
            (root / ".swarm" / "agents.json").write_text(json.dumps(MANIFEST))
            bus = root / ".swarm" / "bus.jsonl"
            bus.write_text("")
            slack, hivey = FakeSlack(), FakeHivey(bus)
            r = relay.Relay(root, slack, hivey, "C1", "human")
            r.state["last_ts"] = "0"
            slack.inbox.append({"ts": "1.000000", "text": "@scout find 3 competitors"})
            r.step()
            self.assertEqual(hivey.sent, [("scout", "@scout find 3 competitors", "human")])
            self.assertEqual(slack.posted, [], "a message from Slack is not echoed back")
            # An agent answers the human on the bus: mirrored once, and the mirror post
            # coming back through history is not re-injected. Its message to the master
            # stays on the bus (agents never talk on Slack).
            with open(bus, "a") as f:
                f.write(json.dumps({"ev": "msg", "id": "a0", "from": "ideas/scout",
                                    "to": "coordinator", "swarm": "ideas", "text": "fyi"}) + "\n")
                f.write(json.dumps({"ev": "msg", "id": "a1", "from": "ideas/scout",
                                    "to": "human", "swarm": "ideas", "text": "found 3"}) + "\n")
                f.write('{"ev": "msg", "id": "torn"')  # half-written line is left for later
            r.step()
            r.step()
            self.assertEqual(len(slack.posted), 1)
            self.assertIn("scout → human", slack.posted[0])
            self.assertEqual(len(hivey.sent), 1)
            # The swarm turns Slack off in its manifest: read live, nothing more is posted.
            (root / ".swarm" / "agents.json").write_text(
                json.dumps({**MANIFEST, "comms": {"slack": "off"}}))
            with open(bus, "a") as f:
                f.write("\n" + json.dumps({"ev": "msg", "id": "a2", "from": "ideas/scout",
                                            "to": "human", "swarm": "ideas",
                                            "text": "found 4"}) + "\n")
            r.step()
            self.assertEqual(len(slack.posted), 1, slack.posted)
            (root / ".swarm" / "agents.json").write_text(json.dumps(MANIFEST))
            # State survives a restart of the relay.
            again = relay.Relay(root, slack, hivey, "C1", "human")
            again.step()
            self.assertEqual(len(slack.posted), 1)
            self.assertEqual(len(hivey.sent), 1)


class QuietMode(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / ".swarm").mkdir()
        (self.root / ".swarm" / "agents.json").write_text(json.dumps(MANIFEST))
        self.bus = self.root / ".swarm" / "bus.jsonl"
        self.bus.write_text("")
        self.slack, self.hivey = FakeSlack(), FakeHivey(self.bus)
        self.quiet = True
        self.direct = []  # posts agents held through swarm_slack.py

        def held_posts(channel):
            taken, self.direct[:] = list(self.direct), []
            return taken

        self.now = 1000.0
        self.relay = relay.Relay(self.root, self.slack, self.hivey, "C1", "human",
                                 quiet=lambda: self.quiet, held_posts=held_posts,
                                 clock=lambda: self.now)
        self.relay.state["last_ts"] = "0"

    def tearDown(self):
        self.tmp.cleanup()

    def agent_reports(self, text):
        with open(self.bus, "a") as f:
            f.write(json.dumps({"ev": "msg", "id": text, "from": "ideas/scout",
                                "to": "human", "swarm": "ideas", "text": text}) + "\n")

    def test_holds_posts_then_sends_one_catch_up(self):
        self.slack.inbox.append({"ts": "1.000000", "text": "@scout keep going overnight"})
        self.relay.step()
        self.now += relay.TALKING_MIN * 60  # the human has gone to bed
        self.agent_reports("found 3")
        self.relay.step()
        self.agent_reports("found 5")
        self.direct.append("*[scout]* posted directly")
        self.relay.step()
        self.assertEqual(self.slack.posted, [], "nothing reaches Slack in quiet mode")
        self.assertEqual(len(self.hivey.sent), 1, "Slack → bus keeps working")
        # Held posts survive a relay restart
        self.relay = relay.Relay(self.root, self.slack, self.hivey, "C1", "human",
                                 quiet=lambda: self.quiet, held_posts=lambda _channel: [])
        self.quiet = False
        self.agent_reports("found 8")
        self.relay.step()
        self.assertEqual(len(self.slack.posted), 2)
        catch_up, after = self.slack.posted
        self.assertTrue(catch_up.startswith("🌙 *Quiet mode ended: 2 updates"))
        self.assertIn("found 3", catch_up)
        self.assertIn("found 5", catch_up)
        self.assertIn("found 8", after)
        self.relay.step()
        self.assertEqual(len(self.slack.posted), 2, "the catch-up is sent once")
        self.assertEqual(len(self.hivey.sent), 1, "our catch-up post is not injected back")

    def test_replies_go_out_while_the_human_is_talking(self):
        self.agent_reports("held overnight")
        self.relay.step()
        self.assertEqual(self.slack.posted, [])
        self.slack.inbox.append({"ts": "1.000000", "text": "hi who are you?"})
        self.agent_reports("I'm scout")
        self.relay.step()
        self.assertEqual(len(self.slack.posted), 2, "held posts and the reply go out")
        self.assertTrue(self.slack.posted[0].startswith("🌙 *1 update held by quiet mode*"))
        self.assertIn("I'm scout", self.slack.posted[1])
        self.now += relay.TALKING_MIN * 60
        self.agent_reports("later")
        self.relay.step()
        self.assertEqual(len(self.slack.posted), 2, "quiet again once the human stops")

    def test_catch_up_includes_direct_posts(self):
        self.direct.append("*[scout]* posted directly")
        self.quiet = False
        self.relay.step()
        self.assertEqual(len(self.slack.posted), 1)
        self.assertIn("1 update while", self.slack.posted[0])
        self.assertIn("posted directly", self.slack.posted[0])

    def test_holds_while_the_human_is_at_the_mac(self):
        self.quiet = False
        here = [True]
        self.relay.here = lambda: here[0]
        self.agent_reports("which option?")
        self.relay.step()
        self.assertEqual(self.slack.posted, [], "at the Mac: read in the app, not Slack")
        here[0] = False  # stepped away
        self.relay.step()
        self.assertEqual(len(self.slack.posted), 1)
        self.assertTrue(self.slack.posted[0].startswith("🖥 *While you were at the Mac: 1 update"))
        self.assertIn("which option?", self.slack.posted[0])
        self.agent_reports("done")
        self.relay.step()
        self.assertIn("done", self.slack.posted[-1], "away: posts go straight to Slack")

    def test_at_the_mac_but_talking_in_slack_posts_at_once(self):
        self.quiet = False
        self.relay.here = lambda: True
        self.slack.inbox.append({"ts": "1.000000", "text": "@scout status?"})
        self.agent_reports("all good")
        self.relay.step()
        self.assertIn("all good", self.slack.posted[-1])

    def test_catch_up_is_bounded(self):
        message = relay.format_catch_up([f"line {n}" for n in range(100)])
        self.assertIn("100 updates", message)
        self.assertIn("last 40", message)
        self.assertNotIn("line 59\n", message)
        self.assertTrue(message.endswith("line 99"))


class HeldPostFiles(unittest.TestCase):
    def test_take_held_posts_claims_the_channel_file_once(self):
        held = relay.hivey_dir() / "quiet-held"
        held.mkdir(parents=True, exist_ok=True)
        (held / "C9.jsonl").write_text(json.dumps({"text": "*[a]* one"}) + "\nnot json\n"
                                       + json.dumps({"text": "*[b]* two"}) + "\n")
        self.assertEqual(relay.take_held_posts("C9"), ["*[a]* one", "*[b]* two"])
        self.assertEqual(relay.take_held_posts("C9"), [])
        self.assertEqual(list(held.iterdir()), [])



class Failures(unittest.TestCase):
    """A broken read (e.g. missing groups:history) must not block posts, and must be reported."""

    def test_read_failure_still_posts_alerts_once_and_recovers(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".swarm").mkdir()
            (root / ".swarm" / "agents.json").write_text(json.dumps(MANIFEST))
            bus = root / ".swarm" / "bus.jsonl"
            bus.write_text("")
            slack, hivey, notes = FakeSlack(), FakeHivey(bus), []
            broken = {"on": True}
            real_history = slack.history

            def history(channel, oldest):
                if broken["on"]:
                    raise RuntimeError("slack conversations.history: missing_scope")
                return real_history(channel, oldest)

            slack.history = history
            r = relay.Relay(root, slack, hivey, "C1", "human", quiet=lambda: False,
                            held_posts=lambda c: [], notify=notes.append)
            r.state["last_ts"] = "0"
            with open(bus, "a") as f:
                f.write(json.dumps({"ev": "msg", "id": "a1", "from": "ideas/coordinator",
                                    "to": "human", "swarm": "ideas", "text": "decisions"}) + "\n")
            errors = r.step()
            self.assertTrue(errors and "missing_scope" in errors[0])
            self.assertEqual(len(slack.posted), 1, "the agent's post still reaches Slack")
            for _ in range(5):
                r.step()
            self.assertEqual(len(notes), 1, "alerts once, not every round")
            self.assertIn("is failing", notes[0])
            self.assertTrue(relay.is_relay_post(slack.posted[-1]), "the alert is never re-injected")
            self.assertEqual(r.wait_seconds(10), 60, "backs off while failing")
            broken["on"] = False
            self.assertEqual(r.step(), [])
            self.assertIn("works again", notes[-1])
            self.assertEqual(r.wait_seconds(10), 10)
            self.assertEqual(hivey.sent, [], "alert posts coming back through history aren't injected")


if __name__ == "__main__":
    unittest.main()


class BotSlack(FakeSlack):
    """Slack with a bot token: the relay's posts come back carrying its bot id."""

    def __init__(self, bot_id="B1", user_id="U_BOT"):
        super().__init__()
        self.me = (bot_id, user_id)

    def identity(self):
        return self.me

    def post(self, channel, text):
        ts = super().post(channel, text)
        if self.me[0]:
            self.inbox[-1]["bot_id"] = self.me[0]
        return ts


class PlainReplies(unittest.TestCase):
    def run_relay(self, slack):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".swarm").mkdir()
            (root / ".swarm" / "agents.json").write_text(json.dumps(MANIFEST))
            bus = root / ".swarm" / "bus.jsonl"
            bus.write_text("")
            hivey = FakeHivey(bus)
            r = relay.Relay(root, slack, hivey, "C1", "human")
            r.state["last_ts"] = "0"
            with open(bus, "a") as f:
                f.write(json.dumps({"ev": "msg", "id": "a1", "from": "ideas/coordinator",
                                    "to": "human", "swarm": "ideas", "text": "found 3"}) + "\n")
            r.step()
            r.state["posted"] = []  # the ts guard is lost (restart, second relay)
            r.step()
            r.step()
            return slack.posted, hivey.sent

    def test_plain_reply_is_not_read_back_as_the_human(self):
        posted, sent = self.run_relay(BotSlack())
        self.assertEqual(posted, ["found 3"])
        self.assertEqual(sent, [], "the relay's own plain post never reaches the bus")

    def test_a_user_token_keeps_the_label(self):
        posted, sent = self.run_relay(BotSlack(bot_id=None, user_id="U_ME"))
        self.assertEqual(len(posted), 1)
        self.assertIn("*coordinator → human*: found 3", posted[0])
        self.assertEqual(sent, [])

    def test_the_humans_messages_still_reach_the_bus(self):
        slack = BotSlack()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".swarm").mkdir()
            (root / ".swarm" / "agents.json").write_text(json.dumps(MANIFEST))
            bus = root / ".swarm" / "bus.jsonl"
            bus.write_text("")
            hivey = FakeHivey(bus)
            r = relay.Relay(root, slack, hivey, "C1", "human")
            r.state["last_ts"] = "0"
            slack.inbox.append({"ts": "1.000000", "user": "U_HUMAN", "text": "how is it going?"})
            r.step()
            self.assertEqual(hivey.sent, [("coordinator", "how is it going?", "human")])
