import { describe, it, expect } from "vitest";
import {
  broadcastBadgeLabel,
  broadcastChipLabel,
  broadcastPill,
  broadcastReach,
  broadcastRoleDescription,
  broadcastRoleOf,
  type BroadcastRoleState,
} from "./broadcastRole";

/** A broadcast from `src` to t2..t4, of which t4 is not connected. */
const state: BroadcastRoleState = {
  active: true,
  sourceTabId: "src",
  targetTabIds: new Set(["src", "t2", "t3", "t4"]),
  connectedTabIds: new Set(["src", "t2", "t3"]),
};

describe("broadcastRoleOf (#9114)", () => {
  it("marks the source", () => {
    expect(broadcastRoleOf("src", state)).toBe("source");
  });

  it("marks a connected member as a live target", () => {
    expect(broadcastRoleOf("t2", state)).toBe("target");
  });

  it("marks a member that is not connected as an offline target", () => {
    expect(broadcastRoleOf("t4", state)).toBe("target-offline");
  });

  it("gives no role to a non-member, an empty panel, or any tab while inactive", () => {
    expect(broadcastRoleOf("other", state)).toBe("none");
    expect(broadcastRoleOf(null, state)).toBe("none");
    expect(broadcastRoleOf("src", { ...state, active: false })).toBe("none");
  });
});

describe("broadcastReach (#9114)", () => {
  it("counts connected members of all members, the source included", () => {
    expect(broadcastReach(state)).toEqual({ connected: 3, total: 4 });
  });

  it("is empty while inactive", () => {
    expect(broadcastReach({ ...state, active: false })).toEqual({ connected: 0, total: 0 });
  });
});

describe("broadcast cue wording (#9114)", () => {
  const reach = { connected: 3, total: 4 };

  it("names each role differently", () => {
    const labels = (["source", "target", "target-offline"] as const).map((role) =>
      broadcastBadgeLabel({ role, sourceTitle: "router-1", reach })
    );
    expect(labels).toEqual([
      "Broadcast source: what you type here goes to 3 terminals",
      "Receives broadcast input from “router-1”",
      "Broadcast target, not connected: input is not sent",
    ]);
    expect(broadcastBadgeLabel({ role: "none", sourceTitle: "", reach })).toBe("");
  });

  it("describes member rows by role, the source as Typing here", () => {
    expect(broadcastRoleDescription("source")).toBe("Typing here");
    expect(broadcastRoleDescription("target")).toBe("Connected");
    expect(broadcastRoleDescription("target-offline")).toBe("Not connected: input is not sent");
  });

  it("says Broadcasting on the source and names the source everywhere else", () => {
    expect(broadcastChipLabel("source", "router-1")).toBe("Broadcasting");
    expect(broadcastChipLabel("target", "router-1")).toBe("Broadcasting from “router-1”");
    expect(broadcastChipLabel("none", "router-1")).toBe("Broadcasting from “router-1”");
  });
});

describe("broadcastPill (#9114)", () => {
  it("counts every terminal when all are connected", () => {
    const pill = broadcastPill({ connected: 4, total: 4 });
    expect(pill.label).toBe("Broadcast (4 terminals)");
    expect(pill.tone).toBe("ok");
  });

  it("shows partial reach as connected of total, in the warning tone", () => {
    const pill = broadcastPill({ connected: 2, total: 4 });
    expect(pill.label).toBe("Broadcast (2/4 connected)");
    expect(pill.tone).toBe("partial");
    expect(pill.tooltip).toContain("only 2 of 4 terminals are connected");
  });

  it("keeps the error tone when nothing is connected", () => {
    const pill = broadcastPill({ connected: 0, total: 4 });
    expect(pill.label).toBe("Broadcast (0/4 connected)");
    expect(pill.tone).toBe("none");
  });
});
