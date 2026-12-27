/**
 * A dropped session in the sidebar file browser (#8930): the browser reads the
 * owning tab's link like the remote editor does, says when it is reconnecting
 * or gone, offers Reconnect, disables the changes, names a lost connection
 * once when a listing fails too (#8996), offers "Start new shell" when the
 * session is lost for good (#8996), lists the folder again once the link
 * is back, and names the transfers that wait for the connection (#9131).
 */
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { fakeBackend, type FakeBackend } from "@/test/fakeBackend";
import { FILE_BROWSER_MOUNT } from "@/test/fileBrowserBackend";
import { useAppStore } from "@/store/appStore";
import { __emitSessionViewForTest, type ProjectedSessionLifecycle } from "@/store/sessionBridge";
import { __emitTransfersViewForTest } from "@/store/transfersBridge";
import type { TransferEntry } from "@/types/transfer";
import { flushAsync } from "@/test/flushAsync";
import { FileBrowser } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import type { FileEntry } from "@/types/connection";
import { seedLayoutState } from "@/test/layoutState";
import { findFileBrowserAction, isActionDisabled } from "@/test/fileBrowserMenu";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onDragDropEvent: vi.fn(() => Promise.resolve(vi.fn())),
  }),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/services/events", () => ({
  onVscodeEditComplete: vi.fn(() => Promise.resolve(vi.fn())),
  onLocalDirChanged: vi.fn(() => Promise.resolve(vi.fn())),
}));

setupSettingsRegion();
setupAgentsRegion();
setupFileBrowsersRegion();
setupVirtualListSizing();

const OWNER_TAB = "tab-1";

const ENTRY: FileEntry = {
  name: "notes.txt",
  path: "/srv/notes.txt",
  isDirectory: false,
  size: 3,
  modified: "",
  permissions: null,
  writable: null,
  isSymlink: false,
  linkTarget: null,
} as FileEntry;

const sshTab: TerminalTab = {
  id: OWNER_TAB,
  sessionId: "ssh-sess-1",
  title: "build box",
  connectionType: "ssh",
  contentType: "terminal",
  config: { type: "ssh", config: { host: "build.example.com", port: 22, username: "root" } },
  panelId: "panel-1",
  isActive: true,
};

let container: HTMLDivElement;
let root: Root;
let backend: FakeBackend;
let listFails: boolean;
let viewVersion = 0;

function el(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

/** Emit the owning tab's projected session lifecycle. */
async function lifecycle(status: ProjectedSessionLifecycle["status"], extra = {}) {
  await act(async () => {
    __emitSessionViewForTest(
      {
        sessions: {
          [OWNER_TAB]: {
            status,
            reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
            ...extra,
          } as ProjectedSessionLifecycle,
        },
      },
      ++viewVersion
    );
  });
  await flushAsync();
}

async function renderSshBrowser() {
  const panel: LeafPanel = { type: "leaf", id: "panel-1", tabs: [sshTab], activeTabId: OWNER_TAB };
  seedLayoutState({ activePanelId: "panel-1", rootPanel: panel });
  useAppStore.setState({
    sidebarView: "files",
    tabCwds: { [OWNER_TAB]: "/srv" },
    connectionTypes: [
      {
        typeId: "ssh",
        displayName: "SSH",
        icon: "folder",
        schema: { groups: [] },
        capabilities: { monitoring: false, fileBrowser: true, resize: false, persistent: false },
      },
    ],
  });
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <FileBrowser />
      </TooltipProvider>
    );
  });
  await flushAsync();
  await flushAsync();
}

beforeEach(async () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
  listFails = false;
  backend = fakeBackend({
    ...FILE_BROWSER_MOUNT,
    session_has_exec_capability: () => true,
    session_list_files: () => {
      if (listFails) throw { code: "connection_lost", message: "SFTP not connected" };
      return [ENTRY];
    },
  });
  await lifecycle("connected");
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("FileBrowser on a dropped session (#8930)", () => {
  it("shows nothing while the link is up", async () => {
    await renderSshBrowser();
    expect(el("file-browser-link-banner")).toBeNull();
    expect(el("file-browser-list")?.getAttribute("data-stale")).toBeNull();
  });

  it("says the connection failed, offers Retry and dims the last listing", async () => {
    const reconnectTerminal = vi.fn();
    useAppStore.setState({ reconnectTerminal } as never);
    await renderSshBrowser();
    await lifecycle("failed", { error: "timed out" });

    const banner = el("file-browser-link-banner")!;
    expect(banner).not.toBeNull();
    // The terminal's heading and verb for a failed connection (#9601).
    expect(banner.querySelector(".ui-pane-notice__heading")?.textContent).toBe("Connection failed");
    expect(banner.textContent).toContain("The connection to build.example.com was lost.");
    expect(banner.textContent).toContain("Retry restores the session's tab and this list.");
    expect(banner.textContent).not.toContain("Reconnect");
    expect(banner.textContent).toContain("last known contents");
    // The editor banner's glyph: the dropped link, not the unplug.
    expect(banner.querySelector("svg.lucide-wifi-off")).not.toBeNull();
    expect(el("file-browser-list")?.getAttribute("data-stale")).toBe("true");

    const reconnect = el("file-browser-link-reconnect") as HTMLButtonElement;
    expect(reconnect.textContent).toBe("Retry");
    await act(async () => reconnect.click());
    expect(reconnectTerminal).toHaveBeenCalledWith(OWNER_TAB);
  });

  it("says the session ended and offers Reconnect once the link is down (#9601)", async () => {
    const reconnectTerminal = vi.fn();
    useAppStore.setState({ reconnectTerminal } as never);
    await renderSshBrowser();
    await lifecycle("disconnected");

    const banner = el("file-browser-link-banner")!;
    expect(banner.querySelector(".ui-pane-notice__heading")?.textContent).toBe("Session ended");
    expect(banner.textContent).toContain("The connection to build.example.com was lost.");
    expect(banner.textContent).toContain("Reconnect restores the session's tab and this list.");
    const reconnect = el("file-browser-link-reconnect") as HTMLButtonElement;
    expect(reconnect.textContent).toBe("Reconnect");
    await act(async () => reconnect.click());
    expect(reconnectTerminal).toHaveBeenCalledWith(OWNER_TAB);
  });

  it("disables the changes and says why while the link is down", async () => {
    await renderSshBrowser();
    await lifecycle("failed", { error: "timed out" });
    for (const id of ["file-browser-upload", "file-browser-paste"]) {
      const action = await findFileBrowserAction(id);
      expect(isActionDisabled(action!), id).toBe(true);
    }
  });

  it("says it is reconnecting, without Reconnect, and keeps the listing undimmed", async () => {
    await renderSshBrowser();
    await lifecycle("reconnecting");
    const banner = el("file-browser-link-banner")!;
    expect(banner.textContent).toContain("Reconnecting to build.example.com…");
    expect(banner.textContent).toContain("Changes wait until it is back.");
    expect(el("file-browser-link-reconnect")).toBeNull();
    expect(el("file-browser-list")?.getAttribute("data-stale")).toBeNull();
  });

  it("lists the folder again once the link is back", async () => {
    await renderSshBrowser();
    await lifecycle("failed", { error: "timed out" });
    const before = backend.callsTo("session_list_files").length;
    await lifecycle("connected");
    expect(el("file-browser-link-banner")).toBeNull();
    expect(backend.callsTo("session_list_files").length).toBeGreaterThan(before);
  });

  it("names a lost connection once, with one Retry, when a listing fails (#8996)", async () => {
    const reconnectTerminal = vi.fn();
    useAppStore.setState({ reconnectTerminal } as never);
    await renderSshBrowser();
    await lifecycle("failed", { error: "timed out" });
    listFails = true;
    await act(async () => {
      await useAppStore.getState().refreshSession();
    });
    await flushAsync();

    // The line is the one notice: no second block, no second Retry.
    expect(el("file-browser-link-banner")).not.toBeNull();
    expect(container.querySelectorAll(".file-browser__error")).toHaveLength(0);
    const reconnects = Array.from(container.querySelectorAll("button")).filter((b) =>
      /Retry|Reconnect/.test(b.textContent ?? "")
    );
    expect(reconnects).toHaveLength(1);
    await act(async () => reconnects[0].click());
    expect(reconnectTerminal).toHaveBeenCalledWith(OWNER_TAB);
  });

  it("offers 'Start new shell' when the session is lost for good (#8996)", async () => {
    const startFreshShellForTab = vi.fn();
    useAppStore.setState({ startFreshShellForTab } as never);
    await renderSshBrowser();
    await lifecycle("sessionLost");

    const banner = el("file-browser-link-banner")!;
    expect(banner).not.toBeNull();
    expect(banner.textContent).toContain("The session on build.example.com can't be resumed.");
    expect(banner.textContent).toContain("Start a new shell to browse and make changes.");
    expect(banner.textContent).not.toContain("Reconnect");
    expect(el("file-browser-link-reconnect")).toBeNull();

    const action = el("file-browser-link-new-shell") as HTMLButtonElement;
    expect(action.textContent).toBe("Start new shell");
    await act(async () => action.click());
    expect(startFreshShellForTab).toHaveBeenCalledWith(OWNER_TAB);
  });
});

describe("FileBrowser names the transfers waiting for a dropped session (#9131)", () => {
  let transfersVersion = 1_000_000;

  async function transfers(queue: Record<string, TransferEntry>) {
    await act(async () => {
      __emitTransfersViewForTest({ queue, minimized: false }, ++transfersVersion);
    });
    await flushAsync();
  }

  function row(id: string, name: string, overrides: Partial<TransferEntry> = {}): TransferEntry {
    return {
      id,
      sessionId: "ssh-sess-1",
      direction: "upload",
      name,
      path: `/srv/${name}`,
      state: "paused",
      transferred: 10,
      totalBytes: 100,
      percent: 10,
      speedBytesPerSec: null,
      etaSeconds: null,
      error: "Waiting for the connection to come back",
      errorCode: "connection_lost",
      updatedAt: 0,
      ...overrides,
    };
  }

  afterEach(async () => {
    await transfers({});
  });

  it("lists the waiting transfers in the lost-link line", async () => {
    await renderSshBrowser();
    await transfers({
      a: row("a", "deploy.tar.gz"),
      b: row("b", "db.sql", { state: "active", error: "Connection reset by peer" }),
      // Not waiting: failed for good, another cause, another session.
      c: row("c", "old.log", { state: "failed" }),
      d: row("d", "secret.key", { errorCode: "permission_denied" }),
      e: row("e", "other.iso", { sessionId: "other-sess" }),
    });
    await lifecycle("reconnecting");
    const line = el("file-browser-link-transfers");
    expect(line?.textContent).toBe(
      "2 transfers wait for the connection and resume once it is back: “deploy.tar.gz” and “db.sql”."
    );
  });

  it("names one waiting transfer and shows no line without any", async () => {
    await renderSshBrowser();
    await lifecycle("failed", { error: "timed out" });
    expect(el("file-browser-link-transfers")).toBeNull();
    await transfers({ a: row("a", "deploy.tar.gz") });
    expect(el("file-browser-link-transfers")?.textContent).toBe(
      "“deploy.tar.gz” waits for the connection and resumes once it is back."
    );
  });
});
