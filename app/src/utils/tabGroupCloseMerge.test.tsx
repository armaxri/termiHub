/**
 * Closing a tab group offers "Move tabs to …" (#8363), as closing a split
 * offers "Merge into …" (#6750): the primary action moves the group's tabs into
 * its neighbouring group and keeps their sessions; closing and ending them is
 * the destructive second choice, whose label names what it ends. "Close other
 * groups" (#8382) asks once for every group it closes, with the same choice.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { getActiveTabGroupId, getLayoutTabGroups } from "@/store/layoutSelectors";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { ConfirmSessionCloseDialog } from "@/components/Terminal/ConfirmSessionCloseDialog";
import { getAllLeaves } from "./panelTree";
import { closeOtherTabGroupsGuarded, closeTabGroupGuarded } from "./tabGroupCloseGuard";

// Local shells without OSC 133 marks are asked of the foreground probe before a
// close decides (#6804); here every one sits at an idle prompt.
vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    sessionForegroundProgram: async () => ({ isShell: true, name: "bash" }),
  };
});

setupSettingsRegion();

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const groupIds = () => getLayoutTabGroups().map((g) => g.id);
const tabsOf = (groupId: string) => {
  const group = getLayoutTabGroups().find((g) => g.id === groupId);
  return group ? getAllLeaves(group.rootPanel).flatMap((l) => l.tabs) : [];
};

/** Add a live local shell to the active group; returns its tab id. */
function liveTab(name: string): string {
  const id = useAppStore.getState().addTab(name, "local");
  useAppStore.getState().setTabSessionId(id, `sess-${name}`);
  return id;
}

/**
 * "Main" holds one live shell; "Staging" (renamed, active) holds two; a third
 * group "Prod" holds one. Returns the ids.
 */
function seed() {
  const main = getActiveTabGroupId();
  useAppStore.getState().renameTabGroup(main, "Main");
  const m = liveTab("m");
  useAppStore.getState().addTabGroup();
  const staging = getActiveTabGroupId();
  useAppStore.getState().renameTabGroup(staging, "Staging");
  const a = liveTab("a");
  const b = liveTab("b");
  useAppStore.getState().addTabGroup();
  const prod = getActiveTabGroupId();
  useAppStore.getState().renameTabGroup(prod, "Prod");
  const p = liveTab("p");
  useAppStore.getState().setActiveTabGroup(staging);
  return { main, staging, prod, m, a, b, p };
}

async function render() {
  await act(async () => {
    root.render(<ConfirmSessionCloseDialog />);
  });
  await flushAsync();
}

async function run(fn: () => void) {
  act(fn);
  await flushAsync();
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("closing a tab group offers moving its tabs (#8363)", () => {
  it("leads with Move tabs to the neighbour and names what the close ends", async () => {
    const { staging, main } = seed();
    await render();
    await run(() => closeTabGroupGuarded(staging));

    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "group",
      tabGroupId: staging,
      liveCount: 2,
      mergeInto: { tabGroupId: main, name: "Main" },
    });
    const dialog = q("confirm-session-close-dialog");
    expect(dialog?.textContent).toContain(
      "Move the tabs into “Main” to keep everything, or close and lose what's marked below."
    );
    expect(dialog?.textContent).toContain("If you close group “Staging”:");
    expect(q("confirm-dialog-confirm")?.textContent).toContain("Move tabs to “Main”");
    expect(q("confirm-dialog-alternate")?.textContent).toContain("Close and end 2 sessions");
    // Move or close is the choice; the opt-out would hide it, as for a panel.
    expect(q("confirm-dialog-dont-ask-again")).toBeNull();
  });

  it("the first group moves into the next one", async () => {
    const { main, staging } = seed();
    await render();
    await run(() => closeTabGroupGuarded(main));
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "group",
      mergeInto: { tabGroupId: staging, name: "Staging" },
    });
  });

  it("Move keeps every session: the tabs land in the neighbour and the group closes", async () => {
    const { staging, main, m, a, b } = seed();
    const closeTab = vi.spyOn(useAppStore.getState(), "closeTab");
    await render();
    await run(() => closeTabGroupGuarded(staging));
    act(() => q("confirm-dialog-confirm")!.click());

    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
    expect(groupIds()).not.toContain(staging);
    const moved = tabsOf(main);
    expect(moved.map((t) => t.id)).toEqual([m, a, b]);
    expect(moved.find((t) => t.id === a)?.sessionId).toBe("sess-a");
    expect(moved.find((t) => t.id === b)?.sessionId).toBe("sess-b");
    expect(closeTab).not.toHaveBeenCalled();
    // The neighbour is shown, with the tab that was active in the group.
    expect(getActiveTabGroupId()).toBe(main);
    const leaf = getAllLeaves(getLayoutTabGroups().find((g) => g.id === main)!.rootPanel)[0];
    expect(leaf.activeTabId).toBe(b);
  });

  it("the destructive close ends the group's tabs", async () => {
    const { staging, main, m } = seed();
    await render();
    await run(() => closeTabGroupGuarded(staging));
    act(() => q("confirm-dialog-alternate")!.click());

    expect(groupIds()).not.toContain(staging);
    expect(tabsOf(main).map((t) => t.id)).toEqual([m]);
  });

  it("closes at once under 'Never ask'", async () => {
    seedSettings({ closeLiveSessionConfirm: "never" });
    const { staging } = seed();
    await render();
    await run(() => closeTabGroupGuarded(staging));
    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
    expect(groupIds()).not.toContain(staging);
  });
});

describe("Close other groups asks once for all of them (#8382)", () => {
  it("raises one confirmation with the counts of every other group", async () => {
    const { staging, main, prod } = seed();
    const setPending = vi.spyOn(useAppStore.getState(), "setPendingSessionCloseConfirm");
    await render();
    await run(() => closeOtherTabGroupsGuarded(staging));

    expect(setPending).toHaveBeenCalledOnce();
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "groups",
      tabGroupIds: [main, prod],
      names: ["Main", "Prod"],
      keep: { tabGroupId: staging, name: "Staging" },
      liveCount: 2,
      dirtyCount: 0,
    });
    const dialog = q("confirm-session-close-dialog");
    expect(dialog?.textContent).toContain("Close 2 other groups?");
    expect(dialog?.textContent).toContain("If you close groups “Main” and “Prod”:");
    expect(dialog?.textContent).toContain(
      "Move the tabs into “Staging” to keep everything, or close and lose what's marked below."
    );
    expect(q("confirm-dialog-confirm")?.textContent).toContain("Move tabs to “Staging”");
    expect(q("confirm-dialog-alternate")?.textContent).toContain("Close and end 2 sessions");
    expect(groupIds()).toEqual([main, staging, prod]);
  });

  it("the destructive close ends every other group and keeps this one", async () => {
    const { staging, a, b } = seed();
    await render();
    await run(() => closeOtherTabGroupsGuarded(staging));
    act(() => q("confirm-dialog-alternate")!.click());

    expect(groupIds()).toEqual([staging]);
    expect(getActiveTabGroupId()).toBe(staging);
    expect(tabsOf(staging).map((t) => t.id)).toEqual([a, b]);
  });

  it("Move gathers every other group's tabs into this one, sessions kept", async () => {
    const { main, staging, m, a, b, p } = seed();
    // Close from a group that is not the shown one.
    useAppStore.getState().setActiveTabGroup(main);
    await render();
    await run(() => closeOtherTabGroupsGuarded(staging));
    act(() => q("confirm-dialog-confirm")!.click());

    expect(groupIds()).toEqual([staging]);
    expect(getActiveTabGroupId()).toBe(staging);
    const tabs = tabsOf(staging);
    expect(tabs.map((t) => t.id)).toEqual([a, b, m, p]);
    expect(tabs.map((t) => t.sessionId)).toEqual(["sess-a", "sess-b", "sess-m", "sess-p"]);
  });

  it("closes them at once when nothing would be lost", async () => {
    const main = getActiveTabGroupId();
    useAppStore.getState().addTabGroup();
    useAppStore.getState().addTabGroup();
    await render();
    await run(() => closeOtherTabGroupsGuarded(main));
    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
    expect(groupIds()).toEqual([main]);
  });
});
