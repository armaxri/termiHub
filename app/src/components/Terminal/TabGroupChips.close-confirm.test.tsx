/**
 * Regression tests for #4306.
 *
 * Closing a tab group from its chip X (or the chip's "Close group" item) used to
 * call `closeTabGroup` directly, ending every live session in the group and
 * dropping unsaved editors with no confirmation. These tests pin that the chip
 * close is routed through the live-session confirm (ConfirmSessionCloseDialog,
 * `kind: "group"`): it prompts when the group holds live sessions or unsaved
 * editors, closes directly when nothing would be lost or under "Never ask", and
 * that cancel keeps the group while the destructive close ends it. Since #8363
 * the dialog leads with moving the tabs into the neighbouring group, as the
 * panel close leads with a merge (see tabGroupCloseMerge.test.tsx).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { TooltipProvider } from "@/components/ui";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { TabGroupChips } from "./TabGroupChips";
import { ConfirmSessionCloseDialog } from "./ConfirmSessionCloseDialog";

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

/**
 * Seed two groups: the first holds a tab of `contentType` (a local shell terminal
 * is live by default), the second is empty and active. Returns the first group's id.
 */
function seedTwoGroups(contentType: "terminal" | "editor" = "terminal"): {
  groupId: string;
  tabId: string;
} {
  const tabId = useAppStore.getState().addTab("shell", "local", undefined, { contentType });
  const groupId = getLayoutTabGroups()[0].id;
  useAppStore.getState().addTabGroup();
  return { groupId, tabId };
}

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <TabGroupChips />
        <ConfirmSessionCloseDialog />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

function clickChipClose(groupId: string) {
  const chip = container.querySelector(`[data-tab-group-id="${groupId}"]`);
  const close = chip?.querySelector<HTMLElement>('[data-testid="tab-group-chip-close"]');
  expect(close).not.toBeNull();
  act(() => close!.click());
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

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

describe("TabGroupChips — closing a group with live sessions", () => {
  it("opens the confirm instead of closing when the group holds a live session", async () => {
    const { groupId } = seedTwoGroups();
    const spy = vi.spyOn(useAppStore.getState(), "closeTabGroup");
    await render();

    clickChipClose(groupId);

    expect(spy).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "group",
      tabGroupId: groupId,
      liveCount: 1,
      dirtyCount: 0,
    });
    // The shared loss list names the session that ends (#9148).
    expect(q("close-loss-outcome-terminate")).not.toBeNull();
  });

  it("cancel keeps the group and its tab", async () => {
    const { groupId } = seedTwoGroups();
    await render();

    clickChipClose(groupId);
    act(() => q("confirm-dialog-cancel")!.click());

    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
    expect(getLayoutTabGroups().map((g) => g.id)).toContain(groupId);
  });

  it("the destructive close ends the group", async () => {
    const { groupId } = seedTwoGroups();
    await render();

    clickChipClose(groupId);
    act(() => q("confirm-dialog-alternate")!.click());

    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
    expect(getLayoutTabGroups().map((g) => g.id)).not.toContain(groupId);
  });

  it("closes directly with no prompt when nothing live would end", async () => {
    const { groupId } = seedTwoGroups("editor");
    await render();

    clickChipClose(groupId);

    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
    expect(getLayoutTabGroups().map((g) => g.id)).not.toContain(groupId);
  });

  it("asks even when the close-confirm choice would not, since moving keeps the sessions", async () => {
    seedSettings({ closeLiveSessionConfirm: "shortcut" });
    const { groupId } = seedTwoGroups();
    await render();

    clickChipClose(groupId);

    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({ kind: "group" });
  });

  it("closes directly under 'Never ask'", async () => {
    seedSettings({ closeLiveSessionConfirm: "never" });
    const { groupId } = seedTwoGroups();
    await render();

    clickChipClose(groupId);

    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
    expect(getLayoutTabGroups().map((g) => g.id)).not.toContain(groupId);
  });

  it("still prompts for unsaved editors even when live-session prompts are off", async () => {
    seedSettings({ closeLiveSessionConfirm: "shortcut" });
    const { groupId, tabId } = seedTwoGroups("editor");
    useAppStore.getState().setEditorDirty(tabId, true);
    await render();

    clickChipClose(groupId);

    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "group",
      tabGroupId: groupId,
      liveCount: 0,
      dirtyCount: 1,
    });
    // The shared loss list names the editor, with its own Save (#9148).
    expect(q("close-loss-outcome-discard")).not.toBeNull();
    expect(q("close-loss-save")).not.toBeNull();
    // The opt-out only covers live sessions, so it is not offered for unsaved work.
    expect(q("confirm-dialog-dont-ask-again")).toBeNull();
  });
});
