"""Swarm workers fold into their coordinator's card and are not listed again as "outside hivey" sessions,
also when the coordinator pane lost its swarm/master tokens (seen after a session restore).
Run: python3 -I skills/hivey-agent-map/tests/test_fleet_team.py [path/to/fleet.py]"""
import importlib.util, json, os, sys
src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..", "scripts", "fleet.py")
sys.path.insert(0, os.path.dirname(os.path.abspath(src)))
spec = importlib.util.spec_from_file_location("fleet", src); f = importlib.util.module_from_spec(spec); spec.loader.exec_module(f)
res = []
def check(name, got, want):
    res.append(got == want); print(("PASS " if got == want else "FAIL ") + f"{name}: got {got!r}, want {want!r}")
def agent(pane, ws, sess, swarm=None, role=None, name=None):
    tok = {"swarm": swarm, "role": role} if swarm else {}
    return {"pane_id": pane, "workspace_id": ws, "agent": "claude", "agent_status": "idle", "name": name,
            "tokens": tok, "agent_session": {"value": sess}}
def desks_for(agents):
    f.sh = lambda cmd, timeout=15, sock=None: json.dumps({"result": {"agents": agents}})
    f.sleepers = lambda hv, hs: []
    f.spaces = lambda hv, sock=None: {}
    return f.desks("hivey", {"name": "s", "default": False, "socket": None})
crew = [agent("wC:p2", "wC", "s-critic", "ideas", "critic", "ideas-critic"),
        agent("wC:p3", "wC", "s-scout", "ideas", "worker", "ideas-scout")]
tagged = desks_for([agent("wC:p1", "wC", "s-lead", "ideas", "master", "ideas")] + crew)
check("tagged_master_gets_team", [len(d["team"]) for d in tagged], [2])
check("tagged_master_carries_member_sessions", sorted(tagged[0]["team_sessions"]), ["s-critic", "s-scout"])
untagged = desks_for([agent("wC:p1", "wC", "s-lead")] + crew)
check("untagged_lead_adopts_team", [(d["role"], len(d["team"])) for d in untagged], [("coordinator", 2)])
check("untagged_lead_carries_member_sessions", sorted(untagged[0]["team_sessions"]), ["s-critic", "s-scout"])
other = desks_for([agent("wB:p1", "wB", "s-solo"), agent("wC:p1", "wC", "s-lead")] + crew)
check("team_joins_lead_in_its_own_workspace", {d["pane"]: len(d["team"]) for d in other}, {"wB:p1": 0, "wC:p1": 2})
# A hivey app chat deleted while a long pass ran (it left desks.json) is dropped when the pass writes.
import tempfile
tmp = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
json.dump({"pid": 1, "desks": [{"id": "superapp/claude/keep", "kind": "claude"}]}, tmp); tmp.close()
f.SUPERAPP_DESKS = f.Path(tmp.name)
got = f.drop_deleted_chats({"agents": [{"id": "superapp/claude/keep", "superapp": {}}, {"id": "superapp/chatgpt/gone", "superapp": {}}, {"id": "w1:p1"}]})
check("deleted_app_chat_dropped_at_write", [d["id"] for d in got["agents"]], ["superapp/claude/keep", "w1:p1"])
f.SUPERAPP_DESKS = f.Path(tmp.name + ".missing")
got = f.drop_deleted_chats({"agents": [{"id": "superapp/claude/x", "superapp": {}}]})
check("unreadable_desks_keeps_chats", [d["id"] for d in got["agents"]], ["superapp/claude/x"])
sys.exit(0 if all(res) else 1)
