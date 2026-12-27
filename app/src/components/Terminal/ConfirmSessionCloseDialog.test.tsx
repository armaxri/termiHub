import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { ConfirmSessionCloseDialog } from "./ConfirmSessionCloseDialog";
import { layoutState } from "@/test/layoutState";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";

setupSettingsRegion();

const toastInfo = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: { ...actual.toast, info: (m: string, o?: unknown) => toastInfo(m, o) },
  };
});

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => root.render(<ConfirmSessionCloseDialog />));
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

describe("ConfirmSessionCloseDialog", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    // The panel-kind spec splits synchronously before rendering; pin to the local
    // reducer (retained resilience fallback) since the mutation cut (#2184) makes
    // the intent path async by default.
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    toastInfo.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders nothing when no request is pending", () => {
    render();
    expect(q("confirm-session-close-dialog")).toBeNull();
  });

  it("tab kind: confirm closes the tab and fires an Undo/Reopen toast", () => {
    useAppStore.getState().addTab("my-server", "ssh", { type: "ssh", config: { host: "h" } });
    const panel = getAllLeaves(layoutState().rootPanel)[0];
    const tabId = panel.tabs[0].id;
    render();

    act(() =>
      useAppStore.getState().setPendingSessionCloseConfirm({
        kind: "tab",
        tabId,
        panelId: panel.id,
        label: "my-server",
        reopen: { title: "my-server", connectionType: "ssh", config: { type: "ssh", config: {} } },
      })
    );

    expect(q("confirm-session-close-dialog")?.textContent).toContain("my-server");

    act(() => q("confirm-dialog-confirm").click());

    expect(getAllLeaves(layoutState().rootPanel)[0].tabs).toHaveLength(0);
    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
    expect(toastInfo).toHaveBeenCalled();
    // The toast carries a Reopen action.
    expect(toastInfo.mock.calls[0][1]).toMatchObject({ action: { label: "Reopen" } });
  });

  it("tab kind: cancel leaves the tab open and shows no toast", () => {
    useAppStore.getState().addTab("keep", "local");
    const panel = getAllLeaves(layoutState().rootPanel)[0];
    render();

    act(() =>
      useAppStore.getState().setPendingSessionCloseConfirm({
        kind: "tab",
        tabId: panel.tabs[0].id,
        panelId: panel.id,
        label: "keep",
        reopen: null,
      })
    );

    act(() => q("confirm-dialog-cancel").click());

    expect(getAllLeaves(layoutState().rootPanel)[0].tabs).toHaveLength(1);
    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
    expect(toastInfo).not.toHaveBeenCalled();
  });

  it("panel kind: shows a count-aware message and removes the panel on confirm", () => {
    useAppStore.getState().addTab("A", "local");
    act(() => useAppStore.getState().splitPanel("horizontal"));
    const leavesBefore = getAllLeaves(layoutState().rootPanel);
    expect(leavesBefore.length).toBe(2);
    const target = layoutState().activePanelId!;
    render();

    act(() =>
      useAppStore.getState().setPendingSessionCloseConfirm({
        kind: "panel",
        panelId: target,
        liveCount: 1,
        tabCount: 1,
        dirtyCount: 0,
      })
    );

    const dialog = q("confirm-session-close-dialog");
    // One sentence on the decision; the loss list names what ends (#9148).
    expect(dialog?.textContent).toContain("Closing loses what's marked below.");

    act(() => q("confirm-dialog-confirm").click());

    expect(getAllLeaves(layoutState().rootPanel).length).toBe(1);
    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
  });

  it("Don't ask again on a pointer close keeps asking only for shortcuts (#5844)", () => {
    seedSettings({ closeLiveSessionConfirm: "always" });
    const updateSettings = vi.fn(() => Promise.resolve());
    useAppStore.setState({ updateSettings });
    useAppStore.getState().addTab("x", "local");
    const panel = getAllLeaves(layoutState().rootPanel)[0];
    render();

    act(() =>
      useAppStore.getState().setPendingSessionCloseConfirm({
        kind: "tab",
        tabId: panel.tabs[0].id,
        panelId: panel.id,
        label: "x",
        reopen: null,
      })
    );

    // Ticking alone must not write — the preference is deferred to confirm.
    act(() => q("confirm-dialog-dont-ask-again").click());
    expect(updateSettings).not.toHaveBeenCalled();

    // Confirming commits the deferred preference.
    act(() => q("confirm-dialog-confirm").click());
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ closeLiveSessionConfirm: "shortcut" })
    );
  });

  it("Don't ask again from the shortcut keeps asking only for mouse closes (#5189, #5844)", () => {
    seedSettings({ closeLiveSessionConfirm: "always" });
    const updateSettings = vi.fn(() => Promise.resolve());
    useAppStore.setState({ updateSettings });
    useAppStore.getState().addTab("w", "local");
    const panel = getAllLeaves(layoutState().rootPanel)[0];
    render();

    act(() =>
      useAppStore.getState().setPendingSessionCloseConfirm({
        kind: "tab",
        tabId: panel.tabs[0].id,
        panelId: panel.id,
        label: "w",
        reopen: null,
        trigger: "shortcut",
      })
    );

    act(() => q("confirm-dialog-dont-ask-again").click());
    act(() => q("confirm-dialog-confirm").click());
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ closeLiveSessionConfirm: "pointer" })
    );
  });

  it("Don't ask again under 'only when a program is running' stops asking (#6751)", () => {
    seedSettings({ closeLiveSessionConfirm: "running" });
    const updateSettings = vi.fn(() => Promise.resolve());
    useAppStore.setState({ updateSettings });
    useAppStore.getState().addTab("r", "local");
    const panel = getAllLeaves(layoutState().rootPanel)[0];
    render();

    act(() =>
      useAppStore.getState().setPendingSessionCloseConfirm({
        kind: "tab",
        tabId: panel.tabs[0].id,
        panelId: panel.id,
        label: "r",
        reopen: null,
        running: { program: "make" },
      })
    );

    act(() => q("confirm-dialog-dont-ask-again").click());
    act(() => q("confirm-dialog-confirm").click());
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ closeLiveSessionConfirm: "never" })
    );
  });

  it("Don't ask again then Cancel does NOT persist the preference", () => {
    const updateSettings = vi.fn(() => Promise.resolve());
    useAppStore.setState({ updateSettings });
    useAppStore.getState().addTab("y", "local");
    const panel = getAllLeaves(layoutState().rootPanel)[0];
    render();

    act(() =>
      useAppStore.getState().setPendingSessionCloseConfirm({
        kind: "tab",
        tabId: panel.tabs[0].id,
        panelId: panel.id,
        label: "y",
        reopen: null,
      })
    );

    act(() => q("confirm-dialog-dont-ask-again").click());
    act(() => q("confirm-dialog-cancel").click());

    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("Confirm without ticking leaves the preference untouched", () => {
    const updateSettings = vi.fn(() => Promise.resolve());
    useAppStore.setState({ updateSettings });
    useAppStore.getState().addTab("z", "local");
    const panel = getAllLeaves(layoutState().rootPanel)[0];
    render();

    act(() =>
      useAppStore.getState().setPendingSessionCloseConfirm({
        kind: "tab",
        tabId: panel.tabs[0].id,
        panelId: panel.id,
        label: "z",
        reopen: null,
      })
    );

    act(() => q("confirm-dialog-confirm").click());

    expect(updateSettings).not.toHaveBeenCalled();
  });
  describe("names what runs (#6751)", () => {
    const text = () => q("confirm-session-close-dialog")?.textContent ?? "";

    it("a tab running a known program names it", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "tab",
          tabId: "t",
          panelId: "p",
          label: "build",
          reopen: null,
          running: { program: "make" },
        })
      );
      expect(text()).toContain("“make” is still running in “build”. Closing the tab ends it.");
    });

    it("a tab running an unnamed program says a program runs", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "tab",
          tabId: "t",
          panelId: "p",
          label: "build",
          reopen: null,
          running: { program: null },
        })
      );
      expect(text()).toContain("A program is still running in “build”.");
    });

    it("a reconnecting agent tab says the session may still run on the agent (#8643)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "tab",
          tabId: "t",
          panelId: "p",
          label: "Build Box",
          reopen: null,
          agentReconnecting: true,
        })
      );
      expect(text()).toContain(
        "The session in “Build Box” may still run on the agent. Closing the tab ends it there."
      );
      expect(text()).not.toContain("live session");
    });

    it("a live remote desktop says it only disconnects (#9542)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "tab",
          tabId: "t",
          panelId: "p",
          label: "desk.example",
          reopen: null,
          paneSession: "remote-desktop",
        })
      );
      expect(text()).toContain(
        "Closing “desk.example” disconnects the remote desktop. Programs on the remote computer keep running."
      );
      expect(text()).not.toContain("live session");
    });

    it("a live file browser says it only disconnects (#9550)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "tab",
          tabId: "t",
          panelId: "p",
          label: "ftp.example",
          reopen: null,
          paneSession: "file-browser",
        })
      );
      expect(text()).toContain(
        "Closing “ftp.example” disconnects the file browser from the server."
      );
      expect(text()).not.toContain("live session");
    });

    it("a remote desktop names the upload the close stops (#9557)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "tab",
          tabId: "t",
          panelId: "p",
          label: "desk",
          reopen: null,
          paneSession: "remote-desktop",
          paneTransfer: "uploading “x.zip” (40%)",
        })
      );
      expect(text()).toContain(
        "Closing “desk” disconnects the remote desktop and stops uploading “x.zip” (40%)."
      );
    });

    it("a tab whose activity is unknown keeps the live-session copy", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "tab",
          tabId: "t",
          panelId: "p",
          label: "zsh",
          reopen: null,
        })
      );
      expect(text()).toContain("Closing “zsh” will end its live session.");
    });

    it("a tab with a running automation names it with the live session (#9028)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "tab",
          tabId: "t",
          panelId: "p",
          label: "Bash 2",
          reopen: null,
          automation: "“Deploy” (step 2 of 5)",
        })
      );
      expect(text()).toContain(
        "Closing “Bash 2” stops “Deploy” (step 2 of 5) and ends its live session."
      );
      // It asks whatever the close-confirm choice, so no opt-out is offered.
      expect(q("confirm-dialog-dont-ask-again")).toBeNull();
    });

    it("a tab running a program and an automation names both (#9028)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "tab",
          tabId: "t",
          panelId: "p",
          label: "build",
          reopen: null,
          running: { program: "make" },
          automation: "“Deploy” (step 2 of 5)",
        })
      );
      expect(text()).toContain(
        "“make” is still running in “build”. Closing the tab ends it and stops “Deploy” (step 2 of 5)."
      );
    });

    it("a taken-over tab with an automation says the session goes on elsewhere (#9027)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "tab",
          tabId: "t",
          panelId: "p",
          label: "tail",
          reopen: null,
          automation: "“Deploy” (step 2 of 5)",
          keeps: "desktop",
        })
      );
      expect(text()).toContain(
        "Closing “tail” stops “Deploy” (step 2 of 5). The session keeps running in the other termiHub; this tab only closes here."
      );
      expect(text()).not.toContain("live session");
    });

    it("a group close counts the automations it stops (#9028)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "group",
          tabGroupId: "g",
          label: "Work",
          liveCount: 2,
          dirtyCount: 0,
          automationCount: 1,
        })
      );
      expect(text()).toContain("Closing loses what's marked below. It also stops 1 automation.");
    });

    it("a group lists the running program, the idle session and the editor as rows (#9148)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "group",
          tabGroupId: "g",
          label: "Work",
          liveCount: 2,
          runningCount: 1,
          dirtyCount: 1,
          rows: {
            sessions: [
              {
                tabId: "b",
                sessionId: "s1",
                title: "build",
                connectionType: "local",
                contentType: "terminal",
                outcome: "terminate",
                activity: { state: "running", program: "make" },
              },
              {
                tabId: "z",
                sessionId: "s2",
                title: "zsh",
                connectionType: "local",
                contentType: "terminal",
                outcome: "terminate",
                activity: { state: "idle" },
              },
            ],
            editors: [{ tabId: "e", title: "notes.md" }],
          },
        })
      );
      expect(text()).toContain("If you close group “Work”:");
      expect(text()).toContain("Ends — running “make”");
      expect(text()).toContain("Ends — idle prompt");
      expect(text()).toContain("Unsaved — discarded");
      // Said once: the message does not count what the rows show.
      expect(text()).not.toContain("live session");
    });

    it("several tabs say the decision in one sentence", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "tabs",
          panelId: "p",
          tabIds: ["a", "b"],
          liveCount: 2,
          runningCount: 2,
          dirtyCount: 0,
          tabCount: 2,
        })
      );
      expect(text()).toContain("Closing loses what's marked below.");
    });

    it("a panel close reads like a group close: one sentence, joined with “and” (#8440)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "panel",
          panelId: "p",
          liveCount: 2,
          tabCount: 2,
          dirtyCount: 0,
          mergeInto: { panelId: "q", place: "Left" },
        })
      );
      expect(text()).toContain(
        "Merge its tabs into the left panel to keep everything, or close and lose what's marked below."
      );
    });

    it("a one-tab panel close names its tab, not a bare 'it' (#9421)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "panel",
          panelId: "p",
          liveCount: 1,
          tabCount: 1,
          dirtyCount: 0,
          mergeInto: { panelId: "q", place: "Left" },
        })
      );
      expect(text()).toContain(
        "Merge its tab into the left panel to keep everything, or close and lose what's marked below."
      );
    });

    it("a group close with a way out ends in the same sentence shape (#8440)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "group",
          tabGroupId: "g",
          label: "Staging",
          liveCount: 2,
          dirtyCount: 0,
          mergeInto: { tabGroupId: "m", name: "Main" },
        })
      );
      expect(text()).toContain(
        "Move the tabs into “Main” to keep everything, or close and lose what's marked below."
      );
    });

    it("a remote desktop row only disconnects, and the red button counts it apart (#9592)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "group",
          tabGroupId: "g",
          label: "Staging",
          liveCount: 2,
          dirtyCount: 0,
          mergeInto: { tabGroupId: "m", name: "Main" },
          rows: {
            sessions: [
              {
                tabId: "b",
                sessionId: "s1",
                title: "build",
                connectionType: "local",
                contentType: "terminal",
                outcome: "terminate",
              },
              {
                tabId: "d",
                sessionId: null,
                title: "desk",
                connectionType: "rdp",
                contentType: "remote-desktop",
                outcome: "terminate",
              },
            ],
            editors: [],
          },
        })
      );
      const pill = document.querySelector('[data-testid="close-loss-outcome-disconnect"]');
      expect(pill?.textContent).toContain("Disconnects — remote programs keep running");
      expect(pill?.className).toContain("close-loss__pill--neutral");
      expect(
        document.querySelectorAll('[data-testid="close-loss-outcome-terminate"]')
      ).toHaveLength(1);
      expect(text()).toContain("Close, end 1 session and disconnect 1");
      expect(text()).not.toContain("end 2 sessions");
    });

    it("close other groups names the one group it closes (#8440)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "groups",
          tabGroupIds: ["a"],
          names: ["Prod"],
          keep: { tabGroupId: "k", name: "Main" },
          liveCount: 1,
          dirtyCount: 0,
          rows: { sessions: [], editors: [] },
        })
      );
      expect(text()).toContain("Close 1 other group?");
      expect(text()).toContain("If you close group “Prod”:");
    });

    it("close other groups names up to three groups, then cuts with “and N more” (#8440)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingSessionCloseConfirm({
          kind: "groups",
          tabGroupIds: ["a", "b", "c", "d", "e"],
          names: ["A", "B", "C", "D", "E"],
          keep: { tabGroupId: "k", name: "Main" },
          liveCount: 5,
          dirtyCount: 0,
          rows: { sessions: [], editors: [] },
        })
      );
      expect(text()).toContain("Close 5 other groups?");
      expect(text()).toContain("If you close groups “A”, “B” and 3 more:");
      expect(text()).toContain(
        "Move the tabs into “Main” to keep everything, or close and lose what's marked below."
      );
    });
  });
});
