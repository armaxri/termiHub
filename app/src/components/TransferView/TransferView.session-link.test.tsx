/**
 * A dropped session in the transfer view's remote pane (#8938): the pane reads
 * the remote tab's link like the sidebar file browser (#8930), shows the same
 * lost-link line with Reconnect, dims a lost session's last listing, turns its
 * changes and the copies off with the reason, names a lost connection once when
 * a listing fails too (#8996), offers "Start new shell" when the session is lost
 * for good (#8996), and lists again once it is back.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { FileEntry } from "@/types/connection";

const api = vi.hoisted(() => ({
  getHomeDir: vi.fn(),
  localListDir: vi.fn(),
  sessionListFiles: vi.fn(),
  sessionSupportsTransferQueue: vi.fn(),
}));
vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return { ...actual, ...api };
});
const engine = vi.hoisted(() => ({
  copyBetweenPanes: vi.fn(),
  probeKeepsRawNames: vi.fn(async () => false),
}));
vi.mock("@/services/paneTransfer", () => engine);
vi.mock("@/store/useProjectedTransfers", () => ({
  useProjectedTransfers: () => ({ queue: {} }),
}));
vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({ remoteAgents: [] }),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendDurableInfo: vi.fn() }));
vi.mock("@/services/fileBookmarksApi", () => ({
  listFileBookmarks: vi.fn(async () => []),
  addFileBookmark: vi.fn(),
  renameFileBookmark: vi.fn(),
  removeFileBookmark: vi.fn(),
  onFileBookmarksRekeyed: vi.fn(() => Promise.resolve(() => {})),
}));

import { TooltipProvider } from "@/components/ui";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { findFileBrowserAction, isActionDisabled } from "@/test/fileBrowserMenu";
import { useAppStore } from "@/store/appStore";
import { useFileBookmarksStore } from "@/store/fileBookmarksStore";
import { __emitSessionViewForTest, type ProjectedSessionLifecycle } from "@/store/sessionBridge";
import type { TabContent } from "@/types/terminal";
import { TransferView } from "./TransferView";
import { offReasonOf } from "@/test/offReason";

setupVirtualListSizing({
  listClass: "transfer-pane__list",
  innerClass: "transfer-pane__list-inner",
  height: 600,
});

const REMOTE_TAB = "tab-ssh";
const PREFIX = "transfer-pane-remote";

function entry(path: string, isDirectory = false): FileEntry {
  return {
    name: path.split("/").pop()!,
    path,
    isDirectory,
    size: 10,
    modified: "",
    permissions: null,
    writable: null,
  };
}

const REMOTE = [entry("/srv/app/a.txt"), entry("/srv/app/logs", true)];

const sshTab = {
  id: REMOTE_TAB,
  sessionId: "s1",
  title: "prod",
  connectionType: "ssh",
  contentType: "terminal",
  config: { type: "ssh", config: { host: "build.example.com" } },
} as TabContent;

let container: HTMLDivElement;
let root: Root;
let listFails: boolean;
let viewVersion = 0;

function q(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** Emit the remote tab's projected session lifecycle. */
async function lifecycle(status: ProjectedSessionLifecycle["status"], extra = {}) {
  await act(async () => {
    __emitSessionViewForTest(
      {
        sessions: {
          [REMOTE_TAB]: {
            status,
            reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
            ...extra,
          } as ProjectedSessionLifecycle,
        },
      },
      ++viewVersion
    );
  });
  await flush();
}

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <TransferView meta={{ remoteTabId: REMOTE_TAB }} isVisible={true} />
      </TooltipProvider>
    );
  });
  await flush();
}

/**
 * Press ArrowDown on the focused menu row and wait until focus reaches
 * `next`: Radix moves it on a timer.
 */
async function arrowDownTo(next: HTMLElement | null) {
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    );
  });
  await act(async () => {
    await vi.waitFor(() => expect(document.activeElement).toBe(next));
  });
}

async function click(el: HTMLElement | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush();
}

beforeEach(async () => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  listFails = false;
  api.getHomeDir.mockResolvedValue("/home/me");
  api.localListDir.mockResolvedValue([entry("/home/me/b.txt")]);
  api.sessionListFiles.mockImplementation(async () => {
    if (listFails) throw { code: "connection_lost", message: "SFTP not connected" };
    return REMOTE;
  });
  api.sessionSupportsTransferQueue.mockResolvedValue(true);
  engine.copyBetweenPanes.mockResolvedValue(true);
  useFileBookmarksStore.setState({ bookmarks: [], loaded: true });
  useAppStore.setState({
    tabContent: { [sshTab.id]: sshTab },
    connectionTypes: [
      { typeId: "ssh", capabilities: { fileBrowser: true } },
    ] as unknown as ReturnType<typeof useAppStore.getState>["connectionTypes"],
  });
  await lifecycle("connected");
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("TransferView remote pane on a dropped session (#8938)", () => {
  it("shows nothing while the link is up", async () => {
    await render();
    expect(q(`${PREFIX}-row-a.txt`)).not.toBeNull();
    expect(q(`${PREFIX}-link-banner`)).toBeNull();
    expect(q(`${PREFIX}-list`)?.getAttribute("data-stale")).toBeNull();
  });

  it("says the connection failed, offers Retry and dims the last listing", async () => {
    const reconnectTerminal = vi.fn();
    useAppStore.setState({ reconnectTerminal } as never);
    await render();
    await lifecycle("failed", { error: "timed out" });

    const banner = q(`${PREFIX}-link-banner`)!;
    expect(banner).not.toBeNull();
    // The terminal's heading and verb for a failed connection (#9601).
    expect(banner.querySelector(".ui-pane-notice__heading")?.textContent).toBe("Connection failed");
    expect(banner.textContent).toContain("The connection to build.example.com was lost.");
    expect(banner.textContent).toContain("last known contents");
    // The file browser's glyph: the dropped link.
    expect(banner.querySelector("svg.lucide-wifi-off")).not.toBeNull();
    // The last listing stays, dimmed.
    expect(q(`${PREFIX}-row-a.txt`)).not.toBeNull();
    expect(q(`${PREFIX}-list`)?.getAttribute("data-stale")).toBe("true");
    // The local pane is not about the session.
    expect(q("transfer-pane-local-link-banner")).toBeNull();

    const reconnect = q(`${PREFIX}-link-reconnect`) as HTMLButtonElement;
    expect(reconnect.textContent).toBe("Retry");
    await act(async () => reconnect.click());
    expect(reconnectTerminal).toHaveBeenCalledWith(REMOTE_TAB);
  });

  it("says the session ended and offers Reconnect once the link is down (#9601)", async () => {
    const reconnectTerminal = vi.fn();
    useAppStore.setState({ reconnectTerminal } as never);
    await render();
    await lifecycle("disconnected");

    const banner = q(`${PREFIX}-link-banner`)!;
    expect(banner.querySelector(".ui-pane-notice__heading")?.textContent).toBe("Session ended");
    const reconnect = q(`${PREFIX}-link-reconnect`) as HTMLButtonElement;
    expect(reconnect.textContent).toBe("Reconnect");
    await act(async () => reconnect.click());
    expect(reconnectTerminal).toHaveBeenCalledWith(REMOTE_TAB);
  });

  it("disables changes and copies, and says why, while the link is down", async () => {
    await render();
    await lifecycle("failed", { error: "timed out" });
    const reason = "The connection to build.example.com was lost. Retry to make changes.";

    const newFolder = await findFileBrowserAction(`${PREFIX}-new-folder`, PREFIX);
    expect(isActionDisabled(newFolder!)).toBe(true);
    expect(q(`${PREFIX}-more-menu-note`)?.textContent).toBe(reason);

    for (const id of ["transfer-view-copy-to-remote", "transfer-view-copy-to-local"]) {
      expect(offReasonOf(q(id)), id).toBe(reason);
    }

    // A key that reaches a change does nothing: F2 opens no rename field and
    // F5 copies nothing.
    await click(q(`${PREFIX}-row-a.txt`));
    const list = q(`${PREFIX}-list`)!;
    for (const k of ["F2", "F5", "Delete"]) {
      await act(async () => {
        list.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
      });
      await flush();
    }
    expect(q(`${PREFIX}-rename-input`)).toBeNull();
    expect(engine.copyBetweenPanes).not.toHaveBeenCalled();
    // F5 says why in the pane, as the arrow does (#9291).
    expect(q(`${PREFIX}-copy-refusal`)?.textContent).toBe(reason);
  });

  it("disables a row's changes in its menu and says why first", async () => {
    await render();
    await lifecycle("reconnecting");
    const trigger = q(`${PREFIX}-actions-a.txt`)!;
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();
    expect(q("agent-reconnecting-menu-note")?.textContent).toBe(
      "Reconnecting to build.example.com… Changes wait until it is back."
    );
    expect(isActionDisabled(q(`${PREFIX}-menu-rename`)!)).toBe(true);
    expect(isActionDisabled(q(`${PREFIX}-menu-new-folder`)!)).toBe(true);
  });

  it("keeps a row menu's off changes reachable by the arrows, each saying why (#9283)", async () => {
    await render();
    await lifecycle("reconnecting");
    const reason = "Reconnecting to build.example.com… Changes wait until it is back.";
    const trigger = q(`${PREFIX}-actions-a.txt`)!;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();

    // Copy as text, then Rename: the arrows no longer skip the off row.
    await act(async () => q(`${PREFIX}-menu-copy-text`)!.focus());
    await arrowDownTo(q(`${PREFIX}-menu-rename`));
    expect(offReasonOf(q(`${PREFIX}-menu-rename`))).toBe(reason);
    await arrowDownTo(q(`${PREFIX}-menu-delete`));
    expect(offReasonOf(q(`${PREFIX}-menu-delete`))).toBe(reason);
    expect(offReasonOf(q(`${PREFIX}-menu-new-folder`))).toBe(reason);
  });

  it("keeps the pane menu's off New folder reachable by the arrows, saying why (#9283)", async () => {
    await render();
    await lifecycle("failed", { error: "timed out" });
    const reason = "The connection to build.example.com was lost. Retry to make changes.";

    const newFolder = (await findFileBrowserAction(`${PREFIX}-new-folder`, PREFIX))!;
    await act(async () => q(`${PREFIX}-bookmarks`)!.focus());
    await arrowDownTo(newFolder);
    expect(offReasonOf(newFolder)).toBe(reason);
  });

  it("says it is reconnecting, without Reconnect, and keeps the listing undimmed", async () => {
    await render();
    await lifecycle("reconnecting");
    const banner = q(`${PREFIX}-link-banner`)!;
    expect(banner.textContent).toContain("Reconnecting to build.example.com…");
    expect(banner.textContent).toContain("Changes wait until it is back.");
    expect(q(`${PREFIX}-link-reconnect`)).toBeNull();
    expect(q(`${PREFIX}-list`)?.getAttribute("data-stale")).toBeNull();
  });

  it("names a lost connection once, with one Retry, when a listing fails (#8996)", async () => {
    const reconnectTerminal = vi.fn();
    useAppStore.setState({ reconnectTerminal } as never);
    await render();
    await lifecycle("failed", { error: "timed out" });
    listFails = true;
    await click(await findFileBrowserAction(`${PREFIX}-refresh`, PREFIX));

    expect(q(`${PREFIX}-link-banner`)).not.toBeNull();
    expect(q(`${PREFIX}-error`)).toBeNull();
    const pane = q(PREFIX)!;
    const reconnects = Array.from(pane.querySelectorAll("button")).filter((b) =>
      /Retry|Reconnect/.test(b.textContent ?? "")
    );
    expect(reconnects).toHaveLength(1);
    await act(async () => reconnects[0].click());
    expect(reconnectTerminal).toHaveBeenCalledWith(REMOTE_TAB);
  });

  it("offers 'Start new shell' when the session is lost for good (#8996)", async () => {
    const startFreshShellForTab = vi.fn();
    useAppStore.setState({ startFreshShellForTab } as never);
    await render();
    await lifecycle("sessionLost");

    const banner = q(`${PREFIX}-link-banner`)!;
    expect(banner).not.toBeNull();
    expect(banner.textContent).toContain("The session on build.example.com can't be resumed.");
    expect(banner.textContent).not.toContain("Reconnect");
    expect(q(`${PREFIX}-link-reconnect`)).toBeNull();

    const action = q(`${PREFIX}-link-new-shell`) as HTMLButtonElement;
    expect(action.textContent).toBe("Start new shell");
    await act(async () => action.click());
    expect(startFreshShellForTab).toHaveBeenCalledWith(REMOTE_TAB);

    expect(offReasonOf(q("transfer-view-copy-to-remote"))).toBe(
      "The session on build.example.com can't be resumed. Start a new shell to make changes."
    );
  });

  it("lists the pane again once the link is back", async () => {
    await render();
    await lifecycle("failed", { error: "timed out" });
    const before = api.sessionListFiles.mock.calls.length;
    await lifecycle("connected");
    expect(q(`${PREFIX}-link-banner`)).toBeNull();
    expect(api.sessionListFiles.mock.calls.length).toBeGreaterThan(before);
    expect(offReasonOf(q("transfer-view-copy-to-local")) ?? "").not.toContain("lost");
  });
});
