import { describe, expect, it } from "vitest";
import { agentChats } from "./agents";

const swarms = [{ slug: "ceo", root: "/x/ceo", agents: [{ key: "ceo", pane_id: "w8:p6", role: "master", queued: 0 }] }] as never;
const panes = [{ pane_id: "w8:p6", agent: "claude", agent_status: "idle", cwd: "/x/ceo" }];

describe("agentChats", () => {
  it("keeps plain pane ids for the default session", () => {
    const [c] = agentChats(panes, swarms);
    expect([c.id, c.paneId, c.hv, c.group]).toEqual(["w8:p6", undefined, undefined, "ceo"]);
  });
  it("tags a named session's chats with it, like the fleet's ids", () => {
    const [c] = agentChats(panes, swarms, "jose");
    expect([c.id, c.paneId, c.hv, c.group, c.swarm]).toEqual(["jose/w8:p6", "w8:p6", "jose", "ceo · jose", "ceo"]);
  });
});
