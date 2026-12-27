/**
 * A live terminal-less file browser in the close confirms (#9550), as a remote
 * desktop is (#9542): the single-tab close asks under the live-session choice
 * with file-browser wording, and the bulk-close, layout replace, window close
 * and quit loss lists show it as a row that disconnects.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import type { FileBrowserTabState, TerminalTab } from "@/types/terminal";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { installSessionLifecycleHarness } from "@/test/sessionLifecycleRegionTestHarness";
import { requestTabClose } from "./tabCloseFlow";
import { assessTabsLoss } from "./bulkCloseLoss";
import { assessLayoutReplace } from "./layoutReplaceGuard";
import { classifyWindowCloseSessions, windowCloseRowOutcome } from "./windowClose";
import { fileBrowserLiveness, tabHoldsSession, tabSessionLiveness } from "./tabLiveSession";
import { FILE_BROWSER_CLOSE_OUTCOME } from "./paneSessionCloseCopy";

setupSettingsRegion();
installSessionLifecycleHarness();

const PANEL = "panel-1";
let closeTab: ReturnType<typeof vi.fn<(tabId: string, panelId: string) => void>>;

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  closeTab = vi.fn<(tabId: string, panelId: string) => void>();
  useAppStore.setState({ closeTab });
});

function files(id = "fb"): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: "ftp.example",
    connectionType: "ftp",
    contentType: "file-browser",
    config: { type: "ftp", config: { host: "ftp.example" } },
    panelId: PANEL,
    isActive: true,
  };
}

const livenessMaps = (state?: FileBrowserTabState) => ({
  terminalExitedTabs: {},
  terminalSpawnErrors: {},
  startingConnects: {},
  sessions: {},
  fileBrowserTabStates: state ? { fb: state } : {},
});

describe("file-browser liveness (#9550)", () => {
  it.each([
    ["connected", "live"],
    ["connecting", "connecting"],
    ["failed", "none"],
    ["ended", "none"],
  ] as const)("%s is %s", (state, liveness) => {
    expect(fileBrowserLiveness(state)).toBe(liveness);
    expect(tabSessionLiveness(files(), livenessMaps(state))).toBe(liveness);
    expect(tabHoldsSession(files(), livenessMaps(state))).toBe(liveness !== "none");
  });

  it("holds nothing before its pane reported a state", () => {
    expect(tabSessionLiveness(files(), livenessMaps())).toBe("none");
  });
});

describe("single-tab close of a file browser (#9550)", () => {
  it("a live file browser asks, marked as a file browser", () => {
    useAppStore.setState({ fileBrowserTabStates: { fb: "connected" } });
    requestTabClose(files(), PANEL, "pointer");
    expect(closeTab).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "tab",
      tabId: "fb",
      paneSession: "file-browser",
    });
  });

  it("closes at once when the live-session confirm is turned off", () => {
    seedSettings({ closeLiveSessionConfirm: "never" });
    useAppStore.setState({ fileBrowserTabStates: { fb: "connected" } });
    requestTabClose(files(), PANEL, "pointer");
    expect(closeTab).toHaveBeenCalledWith("fb", PANEL);
  });

  it("a disconnected file browser closes at once", () => {
    useAppStore.setState({ fileBrowserTabStates: { fb: "ended" } });
    requestTabClose(files(), PANEL, "pointer");
    expect(closeTab).toHaveBeenCalledWith("fb", PANEL);
    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
  });
});

describe("bulk close and layout replace count a live file browser (#9550)", () => {
  it("prompts and lists it with the file-browser outcome", () => {
    const assessed = assessTabsLoss([files()], "pointer", {
      ...useAppStore.getState(),
      fileBrowserTabStates: { fb: "connected" },
    });
    expect(assessed.liveCount).toBe(1);
    expect(assessed.prompt).toBe(true);
    expect(windowCloseRowOutcome(assessed.rows.sessions[0])).toBe(FILE_BROWSER_CLOSE_OUTCOME);
  });

  it("a layout replace counts it once, by the close rule", () => {
    const loss = assessLayoutReplace([files()], {
      ...useAppStore.getState(),
      fileBrowserTabStates: { fb: "connected" },
    });
    expect(loss?.liveCount).toBe(1);
    expect(loss?.rows.sessions).toHaveLength(1);
    expect(windowCloseRowOutcome(loss!.rows.sessions[0])).toBe(FILE_BROWSER_CLOSE_OUTCOME);
  });

  it("a layout replace ignores a disconnected file browser", () => {
    const loss = assessLayoutReplace([files()], {
      ...useAppStore.getState(),
      fileBrowserTabStates: { fb: "ended" },
    });
    expect(loss).toBeNull();
  });
});

describe("window close and quit list a live file browser (#9550)", () => {
  it("a connected file browser is a row that disconnects", () => {
    const rows = classifyWindowCloseSessions(
      [files()],
      new Set(),
      () => ({ state: "unknown" }),
      (tab) => tabSessionLiveness(tab, livenessMaps("connected"))
    );
    expect(rows).toHaveLength(1);
    expect(windowCloseRowOutcome(rows[0])).toBe(FILE_BROWSER_CLOSE_OUTCOME);
  });

  it("the quit dialog lists it", () => {
    const id = useAppStore
      .getState()
      .addTab(
        "ftp.example",
        "ftp",
        { type: "ftp", config: { host: "ftp.example" } },
        { contentType: "file-browser", sessionId: "sess-fb" }
      );
    useAppStore.setState({ fileBrowserTabStates: { [id]: "connected" } });
    const request = useAppStore.getState().assessAppQuit(false, "quit");
    const row = request?.sessions.find((s) => s.tabId === id);
    expect(row).toBeDefined();
    expect(windowCloseRowOutcome(row!)).toBe(FILE_BROWSER_CLOSE_OUTCOME);
  });
});
