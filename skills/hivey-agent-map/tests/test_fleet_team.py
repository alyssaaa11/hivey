"""Swarm workers are listed on their coordinator's card (team) and get their own member desks (stacked under the
coordinator on the page), never again as "outside hivey" sessions, also when the coordinator pane lost its
swarm/master tokens (seen after a session restore) or exited (pharma-assets, 2026-12-04).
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
lead = lambda ds: [d for d in ds if d["role"] != "member"]
check("tagged_master_gets_team", [len(d["team"]) for d in lead(tagged)], [2])
check("members_get_own_desks", sorted((d["name"], d["swarm"], d["swarm_role"]) for d in tagged if d["role"] == "member"),
      [("critic", "ideas", "critic"), ("scout", "ideas", "worker")])
check("member_desk_keeps_its_session", sorted(d["session"] for d in tagged if d["role"] == "member"), ["s-critic", "s-scout"])
check("coordinator_carries_swarm", lead(tagged)[0].get("swarm"), "ideas")
check("tagged_master_carries_member_sessions", sorted(tagged[0]["team_sessions"]), ["s-critic", "s-scout"])
untagged = desks_for([agent("wC:p1", "wC", "s-lead")] + crew)
check("untagged_lead_adopts_team", [(d["role"], len(d["team"]), d.get("swarm")) for d in lead(untagged)], [("coordinator", 2, "ideas")])
check("untagged_lead_carries_member_sessions", sorted(untagged[0]["team_sessions"]), ["s-critic", "s-scout"])
other = desks_for([agent("wB:p1", "wB", "s-solo"), agent("wC:p1", "wC", "s-lead")] + crew)
check("team_joins_lead_in_its_own_workspace", {d["pane"]: len(d["team"]) for d in lead(other)}, {"wB:p1": 0, "wC:p1": 2})
# the coordinator exited but its workers run on: they are member desks, never coordinators or sessions
orphans = desks_for(crew)
check("workers_without_coordinator_stay_members", sorted((d["role"], d["name"]) for d in orphans), [("member", "critic"), ("member", "scout")])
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
# A registered agent whose CLI exited stays on the page as a stopped desk (Alyssa's session jose, 2026-12-04):
# founder-playbook's manifest still said wM:p1 while its pane was the bare shell wB:p1, next to its slack relay;
# ceo was listed "gone" by `swarm list` yet ran live in wE:p1; superintel had no pane left at all.
def sw(slug, root, pane, status="gone", workers=()):
    return {"slug": slug, "root": root, "agents": [{"key": slug, "role": "master", "kind": "claude", "model": "opus",
            "pane_id": pane, "status": status, "queued": 0}, {"key": "slack-relay", "role": "script", "pane_id": "x"}]
            + [{"key": w, "role": "worker", "kind": "claude", "pane_id": "", "status": "gone"} for w in workers]}
reg = [sw("founder-playbook", "/a/founder-playbook", "wM:p1"), sw("ceo", "/a/ceo", "wE:p1"),
       sw("superintel", "/a/superintel", "w9:p1"), sw("app-ideas", "/a/apps_ideas", "wC:p9", workers=["scout"])]
panes = [{"pane_id": "wB:p1", "workspace_id": "wB", "cwd": "/a/founder-playbook"},
         {"pane_id": "wB:p7", "workspace_id": "wB", "cwd": "/a/founder-playbook", "label": "slack relay",
          "tokens": {"role": "script", "swarm": "founder-playbook"}},
         {"pane_id": "w9:p5", "workspace_id": "w9", "cwd": "/a/superintel", "label": "slack relay"}]
live = [{"pane_id": "wE:p1", "cwd": "/a/ceo", "agent": "claude", "tokens": {"swarm": "ceo", "role": "master"}},
        {"pane_id": "wC:p1", "cwd": "/a/apps_ideas", "agent": "claude", "tokens": {}}]
got = {d["swarm"]: d for d in f.stopped_desks(reg, panes, live, {"ceo"}, {"name": "jose", "default": False, "socket": "/s"},
                                              {"wB": {"label": "🚀 founder-playbook", "emoji": "🚀", "name": "founder-playbook"}})}
check("stopped_agent_shown_live_ones_not", sorted(got), ["founder-playbook", "superintel"])
check("stopped_pane_found_by_folder_not_stale_manifest_or_relay", got["founder-playbook"]["pane"], "wB:p1")
check("stopped_desk_id_in_its_session", got["founder-playbook"]["id"], "jose/wB:p1")
check("stopped_desk_restarts_by_swarm_and_key", (got["founder-playbook"]["stopped"], got["founder-playbook"]["agent_key"],
                                                  got["founder-playbook"]["space"]), (True, "founder-playbook", "founder-playbook"))
check("stopped_without_pane_never_borrows_a_relay", (got["superintel"]["pane"], got["superintel"]["id"]), ("", "jose/stopped/superintel"))
check("swarm_live_by_folder_not_shown", "app-ideas" in got, False)
# pharma-assets (2026-12-04): its coordinator exited while its workers ran on in their panes; desks() no longer
# counts a worker's swarm token as a live swarm, so the coordinator shows as a stopped card above them
reg2 = [sw("pharma-assets", "/a/pharma-assets", "wS:p0", workers=["pipeline"])]
live2 = [{"pane_id": "wS:p3", "cwd": "/a/pharma-assets/pipeline", "agent": "claude", "tokens": {"swarm": "pharma-assets", "role": "worker"}}]
got2 = f.stopped_desks(reg2, [], live2, set(), {"name": "default", "default": True, "socket": None}, {})
check("coordinator_gone_workers_live_shows_stopped_coordinator", [(d["swarm"], d["role"], d["stopped"]) for d in got2],
      [("pharma-assets", "coordinator", True)])
sys.exit(0 if all(res) else 1)
