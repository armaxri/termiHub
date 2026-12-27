/**
 * Moving a tab to another tab group without dragging it (#9418): the target
 * group is shown with the moved tab active and focused, the session is kept,
 * and the move is announced.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { useAppStore } from "@/store/appStore";
import { getActiveTabGroupId, getLayoutTabGroups } from "@/store/layoutSelectors";
import { seedTwoGroupLayout } from "@/test/openTabsLayout";
import { getAllLeaves } from "./panelTree";
import {
  activeTabMoveSource,
  moveActiveTabToTabGroup,
  moveTabToTabGroup,
  movedToGroupAnnouncement,
  tabGroupMoveTargets,
} from "./tabGroupMove";

const { announce } = vi.hoisted(() => ({ announce: vi.fn() }));
vi.mock("@/services/announcer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/announcer")>()),
  announce,
}));

const group = (id: string) => getLayoutTabGroups().find((g) => g.id === id);
const tabIdsOf = (id: string) =>
  getAllLeaves(group(id)!.rootPanel).flatMap((l) => l.tabs.map((t) => t.id));

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  announce.mockClear();
  seedTwoGroupLayout();
});

describe("tabGroupMoveTargets", () => {
  it("lists every group but the shown one, in strip order", () => {
    expect(tabGroupMoveTargets(getLayoutTabGroups(), "g-main").map((g) => g.id)).toEqual(["g-lab"]);
  });
});

describe("moveTabToTabGroup", () => {
  it("moves the tab to the group, shows that group, and makes the tab active and focused", () => {
    const focus = vi.fn();
    window.addEventListener("termihub:focus-terminal", focus);
    const moved = moveTabToTabGroup("prod", "p-left", { kind: "existing", groupId: "g-lab" });
    window.removeEventListener("termihub:focus-terminal", focus);
    expect(moved).toBe(true);
    expect(getActiveTabGroupId()).toBe("g-lab");
    expect(tabIdsOf("g-lab")).toEqual(["db", "prod"]);
    expect(tabIdsOf("g-main")).not.toContain("prod");
    const lab = getAllLeaves(group("g-lab")!.rootPanel)[0];
    expect(lab.activeTabId).toBe("prod");
    expect(focus).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith("Moved “prod” to group “Lab”");
  });

  it("moves the tab to a new group and shows it", () => {
    const moved = moveTabToTabGroup("logs", "p-right", { kind: "new" });
    expect(moved).toBe(true);
    const groups = getLayoutTabGroups();
    expect(groups).toHaveLength(3);
    const created = groups[2];
    expect(getActiveTabGroupId()).toBe(created.id);
    expect(tabIdsOf(created.id)).toEqual(["logs"]);
    expect(announce).toHaveBeenCalledWith(movedToGroupAnnouncement("Logs", created.name));
  });

  it("is a no-op for the shown group, a missing group or a tab not in that panel", () => {
    expect(moveTabToTabGroup("prod", "p-left", { kind: "existing", groupId: "g-main" })).toBe(
      false
    );
    expect(moveTabToTabGroup("prod", "p-left", { kind: "existing", groupId: "nope" })).toBe(false);
    expect(moveTabToTabGroup("logs", "p-left", { kind: "existing", groupId: "g-lab" })).toBe(false);
    expect(getActiveTabGroupId()).toBe("g-main");
    expect(tabIdsOf("g-lab")).toEqual(["db"]);
    expect(announce).not.toHaveBeenCalled();
  });
});

describe("moveActiveTabToTabGroup", () => {
  it("moves the focused panel's active tab", () => {
    expect(activeTabMoveSource()).toEqual({ tabId: "local", panelId: "p-left" });
    expect(moveActiveTabToTabGroup({ kind: "existing", groupId: "g-lab" })).toBe(true);
    expect(tabIdsOf("g-lab")).toEqual(["db", "local"]);
  });
});
