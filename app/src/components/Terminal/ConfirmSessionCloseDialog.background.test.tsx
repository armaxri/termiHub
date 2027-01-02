/**
 * The opt-in confirm before closing a background session's tab (#10158): it is
 * the shared close dialog, worded with what keeps running and where, and its
 * "Don't ask again" turns that confirm back off. The old hand-built detach
 * notice is gone.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { resetReopenToastBatch } from "@/utils/reopenTab";
import { ConfirmSessionCloseDialog } from "./ConfirmSessionCloseDialog";
import { layoutState } from "@/test/layoutState";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";

setupSettingsRegion();

const toastInfo = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      info: (m: string, o?: unknown) => toastInfo(m, o),
      isActive: () => false,
    },
  };
});

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

/** Open a tab and raise the background-session confirm for it. */
function askForBackgroundTab(host?: string): void {
  useAppStore.getState().addTab("Nightly build", "ssh", { type: "ssh", config: { host: "h" } });
  const panel = getAllLeaves(layoutState().rootPanel)[0];
  act(() => root.render(<ConfirmSessionCloseDialog />));
  act(() =>
    useAppStore.getState().setPendingSessionCloseConfirm({
      kind: "tab",
      tabId: panel.tabs[0].id,
      panelId: panel.id,
      label: "Nightly build",
      reopen: {
        title: "Nightly build",
        connectionType: "ssh",
        config: { type: "ssh", config: {} },
        background: { connectionId: "pc-1" },
      },
      keeps: "background",
      ...(host ? { host } : {}),
    })
  );
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  toastInfo.mockClear();
  resetReopenToastBatch();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("the background-session close confirm (#10158)", () => {
  it("says the tab only closes and names where the session keeps running", () => {
    askForBackgroundTab("Raspberry Pi");
    const dialog = q("confirm-session-close-dialog");
    expect(dialog.textContent).toContain("Close tab?");
    expect(dialog.textContent).toContain(
      "Closing “Nightly build” only closes the tab. The session keeps running on Raspberry Pi."
    );
    expect(dialog.textContent).not.toContain("Use Stop in the sidebar");
  });

  it("says it keeps running in the background when there is no agent to name", () => {
    askForBackgroundTab();
    expect(q("confirm-session-close-dialog").textContent).toContain(
      "The session keeps running in the background."
    );
  });

  it("closing loses nothing, so its button is not the destructive red", () => {
    askForBackgroundTab("Raspberry Pi");
    const confirm = q("confirm-dialog-confirm");
    expect(confirm.textContent).toBe("Close tab");
    expect(confirm.classList).toContain("ui-btn--primary");
  });

  it("confirm closes the tab and offers Reattach", () => {
    askForBackgroundTab("Raspberry Pi");
    act(() => q("confirm-dialog-confirm").click());
    expect(getAllLeaves(layoutState().rootPanel)[0].tabs).toHaveLength(0);
    const opts = toastInfo.mock.calls[toastInfo.mock.calls.length - 1][1] as {
      action: { label: string };
    };
    expect(opts.action.label).toBe("Reattach");
  });

  it("Don't ask again turns off this confirm, not the live-session one", () => {
    seedSettings({ closeLiveSessionConfirm: "always", confirmCloseBackgroundTab: true });
    const updateSettings = vi.fn(() => Promise.resolve());
    useAppStore.setState({ updateSettings });
    askForBackgroundTab("Raspberry Pi");
    expect(q("confirm-dialog-dont-ask-again").textContent).toContain("Don't ask again");
    act(() => q("confirm-dialog-dont-ask-again").click());
    act(() => q("confirm-dialog-confirm").click());
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        confirmCloseBackgroundTab: false,
        closeLiveSessionConfirm: "always",
      })
    );
  });

  it("the hand-built detach notice is gone", () => {
    expect(Object.keys(import.meta.glob("./ConfirmDetachTabDialog.tsx"))).toEqual([]);
    expect("pendingAttachedTabCloseConfirm" in useAppStore.getState()).toBe(false);
  });
});
