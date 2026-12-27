/**
 * An upload running through a remote desktop's or file browser's file route
 * is named in the close confirms (#9557): the single-tab close, the bulk-close
 * and window-close loss rows and the quit dialog say the close stops it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import { __emitTransfersViewForTest, stopTransfersSubscription } from "@/store/transfersBridge";
import { fakeTransferEntry, transfersView } from "@/test/transferHarness";
import type { TerminalTab } from "@/types/terminal";
import type { TransferEntry } from "@/types/transfer";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { installSessionLifecycleHarness } from "@/test/sessionLifecycleRegionTestHarness";
import { requestTabClose } from "./tabCloseFlow";
import { assessTabsLoss } from "./bulkCloseLoss";
import { classifyWindowCloseSessions, windowCloseRowOutcome } from "./windowClose";
import { tabSessionLiveness } from "./tabLiveSession";
import {
  REMOTE_DESKTOP_CLOSE_OUTCOME,
  paneSessionCloseMessage,
  paneSessionCloseOutcome,
  paneSessionTransferPhrase,
} from "./paneSessionCloseCopy";
import { paneTransferOf, runningSessionTransfers } from "./paneSessionTransfer";

setupSettingsRegion();
installSessionLifecycleHarness();

const PANEL = "panel-1";
let closeTab: ReturnType<typeof vi.fn<(tabId: string, panelId: string) => void>>;
let version = 0;

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  closeTab = vi.fn<(tabId: string, panelId: string) => void>();
  useAppStore.setState({ closeTab });
});

afterEach(() => {
  stopTransfersSubscription();
  version = 0;
});

function queueTransfers(entries: TransferEntry[]): void {
  __emitTransfersViewForTest(transfersView(entries), ++version);
}

function upload(id: string, overrides: Partial<TransferEntry> = {}): TransferEntry {
  return fakeTransferEntry(id, {
    sessionId: "sess-rd",
    direction: "upload",
    name: `${id}.zip`,
    percent: 40,
    ...overrides,
  });
}

function desktop(): TerminalTab {
  return {
    id: "rd",
    sessionId: "sess-rd",
    title: "desk",
    connectionType: "rdp",
    contentType: "remote-desktop",
    config: { type: "rdp", config: { host: "desk.example" } },
    panelId: PANEL,
    isActive: true,
  };
}

function files(): TerminalTab {
  return {
    id: "fb",
    sessionId: "sess-fb",
    title: "ftp.example",
    connectionType: "ftp",
    contentType: "file-browser",
    config: { type: "ftp", config: { host: "ftp.example" } },
    panelId: PANEL,
    isActive: true,
  };
}

describe("the wording (#9557)", () => {
  it("names one transfer with its percent, as a close names an automation", () => {
    expect(paneSessionTransferPhrase([upload("x")])).toBe("uploading “x.zip” (40%)");
    expect(paneSessionTransferPhrase([upload("x", { percent: null })])).toBe("uploading “x.zip”");
    expect(paneSessionTransferPhrase([upload("x", { direction: "download" })])).toBe(
      "downloading “x.zip” (40%)"
    );
  });

  it("counts several, by direction when they go one way", () => {
    expect(paneSessionTransferPhrase([upload("a"), upload("b")])).toBe("2 uploads");
    expect(paneSessionTransferPhrase([upload("a"), upload("b", { direction: "download" })])).toBe(
      "2 transfers"
    );
    expect(paneSessionTransferPhrase([])).toBeNull();
  });

  it("the single-tab body and the row outcome name it", () => {
    expect(paneSessionCloseMessage("remote-desktop", "desk", "uploading “x.zip” (40%)")).toBe(
      "Closing “desk” disconnects the remote desktop and stops uploading “x.zip” (40%). Programs on the remote computer keep running."
    );
    expect(paneSessionCloseMessage("file-browser", "ftp", "uploading “x.zip”")).toBe(
      "Closing “ftp” disconnects the file browser from the server and stops uploading “x.zip”."
    );
    expect(paneSessionCloseOutcome("remote-desktop", "uploading “x.zip” (40%)")).toBe(
      "Disconnects — stops uploading “x.zip” (40%)"
    );
    expect(paneSessionCloseOutcome("remote-desktop", null)).toBe(REMOTE_DESKTOP_CLOSE_OUTCOME);
  });
});

describe("what a close stops (#9557)", () => {
  it("only the session's running or queued transfers, a folder copy once", () => {
    const group = { id: "g1", name: "photos", destination: "/home/photos" };
    const queue = transfersView([
      upload("running"),
      upload("waiting", { state: "queued", percent: null }),
      upload("held", { state: "paused" }),
      upload("done", { state: "completed", percent: 100 }),
      upload("other", { sessionId: "sess-other" }),
      upload("f1", { group }),
      upload("f2", { group, state: "queued" }),
    ]).queue;
    expect(runningSessionTransfers(queue, "sess-rd").map((t) => t.name)).toEqual([
      "running.zip",
      "waiting.zip",
      "photos",
    ]);
    expect(runningSessionTransfers(queue, null)).toEqual([]);
  });

  it("a terminal tab's transfers are not a pane session's", () => {
    const queue = transfersView([upload("x", { sessionId: "sess-t" })]).queue;
    expect(paneTransferOf({ contentType: "terminal", sessionId: "sess-t" }, queue)).toBeNull();
  });
});

describe("single-tab close names the upload (#9557)", () => {
  it("a remote desktop uploading through its Files route", () => {
    queueTransfers([upload("x")]);
    useAppStore.setState({ remoteDesktopStates: { rd: "active" } });
    requestTabClose(desktop(), PANEL, "pointer");
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      paneSession: "remote-desktop",
      paneTransfer: "uploading “x.zip” (40%)",
    });
  });

  it("a file browser uploading on its session", () => {
    queueTransfers([upload("x", { sessionId: "sess-fb" })]);
    useAppStore.setState({ fileBrowserTabStates: { fb: "connected" } });
    requestTabClose(files(), PANEL, "pointer");
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      paneSession: "file-browser",
      paneTransfer: "uploading “x.zip” (40%)",
    });
  });

  it("says nothing of a transfer when none runs", () => {
    queueTransfers([upload("x", { state: "completed" })]);
    useAppStore.setState({ remoteDesktopStates: { rd: "active" } });
    requestTabClose(desktop(), PANEL, "pointer");
    const request = useAppStore.getState().pendingSessionCloseConfirm;
    expect(request).toMatchObject({ paneSession: "remote-desktop" });
    expect(request).not.toHaveProperty("paneTransfer");
  });
});

describe("loss rows and the quit dialog name the upload (#9557)", () => {
  it("a bulk close's row", () => {
    queueTransfers([upload("x")]);
    const assessed = assessTabsLoss([desktop()], "pointer", {
      ...useAppStore.getState(),
      remoteDesktopStates: { rd: "active" },
    });
    expect(windowCloseRowOutcome(assessed.rows.sessions[0])).toBe(
      "Disconnects — stops uploading “x.zip” (40%)"
    );
  });

  it("a window close's row", () => {
    queueTransfers([upload("x")]);
    const rows = classifyWindowCloseSessions(
      [desktop()],
      new Set(),
      () => ({ state: "unknown" }),
      (tab) =>
        tabSessionLiveness(tab, {
          terminalExitedTabs: {},
          terminalSpawnErrors: {},
          startingConnects: {},
          sessions: {},
          remoteDesktopStates: { rd: "active" },
        })
    );
    expect(windowCloseRowOutcome(rows[0])).toBe("Disconnects — stops uploading “x.zip” (40%)");
  });

  it("the quit dialog's row", () => {
    const id = useAppStore
      .getState()
      .addTab(
        "desk",
        "rdp",
        { type: "rdp", config: { host: "desk.example" } },
        { contentType: "remote-desktop", sessionId: "sess-rd" }
      );
    queueTransfers([upload("x")]);
    useAppStore.setState({ remoteDesktopStates: { [id]: "active" } });
    const request = useAppStore.getState().assessAppQuit(false, "quit");
    const row = request?.sessions.find((s) => s.tabId === id);
    expect(windowCloseRowOutcome(row!)).toBe("Disconnects — stops uploading “x.zip” (40%)");
  });
});
