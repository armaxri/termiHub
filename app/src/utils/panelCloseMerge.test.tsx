/**
 * Closing a split offers "Merge into …" (#6750): the primary action moves the
 * panel's tabs into its neighbour and keeps their sessions; closing and ending
 * them stays available as the destructive second choice.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { layoutState } from "@/test/layoutState";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { ConfirmSessionCloseDialog } from "@/components/Terminal/ConfirmSessionCloseDialog";
import { getAllLeaves } from "./panelTree";
import { closePanelGuarded } from "./tabGroupCloseGuard";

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
const leaves = () => getAllLeaves(layoutState().rootPanel);

/** Left panel with one shell; right (active) panel with two live shells. */
function seed() {
  useAppStore.getState().addTab("left", "local");
  const leftId = layoutState().activePanelId!;
  act(() => useAppStore.getState().splitPanel("horizontal"));
  const rightId = layoutState().activePanelId!;
  const a = useAppStore.getState().addTab("a", "local", undefined, { panelId: rightId });
  const b = useAppStore.getState().addTab("b", "local", undefined, { panelId: rightId });
  useAppStore.getState().setTabSessionId(a, "sess-a");
  useAppStore.getState().setTabSessionId(b, "sess-b");
  return { leftId, rightId, a, b };
}

async function render() {
  await act(async () => {
    root.render(<ConfirmSessionCloseDialog />);
  });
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
});

describe("closing a split offers a merge (#6750)", () => {
  it("raises the dialog with the neighbour to merge into", async () => {
    const { leftId, rightId } = seed();
    await render();
    act(() => closePanelGuarded(rightId));
    await flushAsync();
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "panel",
      panelId: rightId,
      liveCount: 2,
      mergeInto: { panelId: leftId, place: "Left" },
    });
    const dialog = q("confirm-session-close-dialog");
    expect(dialog?.textContent).toContain(
      "Closing this panel will close 2 tabs and end 2 live sessions. Merging them into the left panel instead keeps every session."
    );
    expect(q("confirm-dialog-confirm")?.textContent).toContain("Merge into left panel");
    expect(q("confirm-dialog-alternate")?.textContent).toContain("Close and end 2 sessions");
    // Merge or close is the choice; the opt-out would hide it.
    expect(q("confirm-dialog-dont-ask-again")).toBeNull();
  });

  it("asks even when the close-confirm choice would not, since a merge keeps the sessions", () => {
    seedSettings({ closeLiveSessionConfirm: "shortcut" });
    const { rightId } = seed();
    act(() => closePanelGuarded(rightId));
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({ kind: "panel" });
  });

  it("closes at once under 'Never ask'", () => {
    seedSettings({ closeLiveSessionConfirm: "never" });
    const { rightId } = seed();
    act(() => closePanelGuarded(rightId));
    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
    expect(leaves().map((l) => l.id)).not.toContain(rightId);
  });

  it("Merge moves the tabs into the neighbour, keeps their sessions and drops the split", async () => {
    const { leftId, rightId, a, b } = seed();
    await render();
    act(() => closePanelGuarded(rightId));
    await flushAsync();
    act(() => q("confirm-dialog-confirm")!.click());
    await flushAsync();
    expect(leaves().map((l) => l.id)).toEqual([leftId]);
    const tabs = leaves()[0].tabs;
    expect(tabs.map((t) => t.id).slice(-2)).toEqual([a, b]);
    expect(tabs.find((t) => t.id === a)?.sessionId).toBe("sess-a");
    expect(tabs.find((t) => t.id === b)?.sessionId).toBe("sess-b");
    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
  });

  it("the secondary action closes the panel and ends its sessions", async () => {
    const { leftId, rightId, a } = seed();
    await render();
    act(() => closePanelGuarded(rightId));
    await flushAsync();
    act(() => q("confirm-dialog-alternate")!.click());
    await flushAsync();
    expect(leaves().map((l) => l.id)).toEqual([leftId]);
    expect(leaves()[0].tabs.map((t) => t.id)).not.toContain(a);
  });
});
