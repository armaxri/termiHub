/**
 * A live remote desktop in the close confirms (#9542): the single-tab close
 * asks under the live-session choice with remote-desktop wording, and the
 * bulk-close and quit loss lists show it as a row that disconnects.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import type { TerminalTab } from "@/types/terminal";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { installSessionLifecycleHarness } from "@/test/sessionLifecycleRegionTestHarness";
import { requestTabClose } from "./tabCloseFlow";
import { assessTabsLoss } from "./bulkCloseLoss";
import { classifyWindowCloseSessions, windowCloseRowOutcome } from "./windowClose";
import { tabSessionLiveness } from "./tabLiveSession";
import { REMOTE_DESKTOP_CLOSE_OUTCOME } from "./paneSessionCloseCopy";

setupSettingsRegion();
installSessionLifecycleHarness();

const PANEL = "panel-1";
let closeTab: ReturnType<typeof vi.fn<(tabId: string, panelId: string) => void>>;

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  closeTab = vi.fn<(tabId: string, panelId: string) => void>();
  useAppStore.setState({ closeTab });
});

function desktop(id = "rd"): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: "desk.example",
    connectionType: "rdp",
    contentType: "remote-desktop",
    config: { type: "rdp", config: { host: "desk.example" } },
    panelId: PANEL,
    isActive: true,
  };
}

describe("single-tab close of a remote desktop (#9542)", () => {
  it("a live remote desktop asks, marked as a remote desktop", () => {
    useAppStore.setState({ remoteDesktopStates: { rd: "active" } });
    requestTabClose(desktop(), PANEL, "pointer");
    expect(closeTab).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "tab",
      tabId: "rd",
      paneSession: "remote-desktop",
    });
  });

  it("closes at once when the live-session confirm is turned off", () => {
    seedSettings({ closeLiveSessionConfirm: "never" });
    useAppStore.setState({ remoteDesktopStates: { rd: "active" } });
    requestTabClose(desktop(), PANEL, "pointer");
    expect(closeTab).toHaveBeenCalledWith("rd", PANEL);
  });

  it("an ended remote desktop closes at once", () => {
    useAppStore.setState({ remoteDesktopStates: { rd: "closed" } });
    requestTabClose(desktop(), PANEL, "pointer");
    expect(closeTab).toHaveBeenCalledWith("rd", PANEL);
    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
  });
});

describe("bulk close counts a live remote desktop (#9542)", () => {
  it("prompts and lists it with the remote-desktop outcome", () => {
    const state = useAppStore.getState();
    const assessed = assessTabsLoss([desktop()], "pointer", {
      ...state,
      remoteDesktopStates: { rd: "active" },
    });
    expect(assessed.liveCount).toBe(1);
    expect(assessed.prompt).toBe(true);
    expect(assessed.rows.sessions).toHaveLength(1);
    expect(windowCloseRowOutcome(assessed.rows.sessions[0])).toBe(REMOTE_DESKTOP_CLOSE_OUTCOME);
  });
});

describe("window close and quit list a live remote desktop (#9542)", () => {
  const livenessOf = (state: "active" | "closed") => (tab: TerminalTab) =>
    tabSessionLiveness(tab, {
      terminalExitedTabs: {},
      terminalSpawnErrors: {},
      startingConnects: {},
      sessions: {},
      remoteDesktopStates: { rd: state },
    });

  it("a connected remote desktop is a row that disconnects", () => {
    const rows = classifyWindowCloseSessions(
      [desktop()],
      new Set(),
      () => ({ state: "unknown" }),
      livenessOf("active")
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tabId: "rd", outcome: "terminate" });
    expect(windowCloseRowOutcome(rows[0])).toBe(REMOTE_DESKTOP_CLOSE_OUTCOME);
  });

  it("an ended remote desktop is not listed", () => {
    expect(
      classifyWindowCloseSessions([desktop()], new Set(), undefined, livenessOf("closed"))
    ).toEqual([]);
  });

  it("the quit dialog lists it", () => {
    const id = useAppStore.getState().addTab(
      "desk.example",
      "rdp",
      { type: "rdp", config: { host: "desk.example" } },
      {
        contentType: "remote-desktop",
        sessionId: "sess-rd",
      }
    );
    useAppStore.setState({ remoteDesktopStates: { [id]: "active" } });
    const request = useAppStore.getState().assessAppQuit(false, "quit");
    const row = request?.sessions.find((s) => s.tabId === id);
    expect(row).toBeDefined();
    expect(windowCloseRowOutcome(row!)).toBe(REMOTE_DESKTOP_CLOSE_OUTCOME);
  });
});
