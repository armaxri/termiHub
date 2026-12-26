/**
 * Files dragged in from Finder or Explorer onto the transfer view (#8999)
 * land like on the File browser (#8932): on the remote pane they upload into
 * the folder row under the pointer, else into the folder shown, through the
 * pane copy path; on the local pane they are copied there; while the remote
 * link is down the overlay says why and nothing is uploaded (#8997). Driven
 * through the real panes with the Tauri drag-drop events and layout stubbed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { FileEntry } from "@/types/connection";

type DragDropHandler = (event: {
  payload: { type: string; paths?: string[]; position?: { x: number; y: number } };
}) => void;
const dragDrop = vi.hoisted(() => ({ handlers: [] as DragDropHandler[] }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onDragDropEvent: vi.fn((handler: DragDropHandler) => {
      dragDrop.handlers.push(handler);
      return Promise.resolve(vi.fn());
    }),
  }),
}));

const api = vi.hoisted(() => ({
  getHomeDir: vi.fn(),
  localStat: vi.fn(),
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
import { invoke } from "@tauri-apps/api/core";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { useAppStore } from "@/store/appStore";
import { useFileBookmarksStore } from "@/store/fileBookmarksStore";
import { __emitSessionViewForTest, type ProjectedSessionLifecycle } from "@/store/sessionBridge";
import type { TabContent } from "@/types/terminal";
import { TransferView } from "./TransferView";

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
const LOCAL = [entry("/home/me/b.txt"), entry("/home/me/docs", true)];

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
let viewVersion = 0;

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

/** Viewport rects per testid: the local pane left, the remote pane right. */
const LAYOUT: Record<string, [left: number, top: number, width: number, height: number]> = {
  "transfer-pane-local": [0, 0, 300, 600],
  "transfer-pane-local-row-b.txt": [0, 100, 300, 28],
  "transfer-pane-local-row-docs": [0, 128, 300, 28],
  "transfer-pane-remote": [400, 0, 300, 600],
  [`${PREFIX}-row-a.txt`]: [400, 100, 300, 28],
  [`${PREFIX}-row-logs`]: [400, 128, 300, 28],
};

/** The testid an element is laid out by: its own, or its row button's. */
function layoutId(el: Element): string | null {
  const own = el.getAttribute("data-testid");
  if (own) return own;
  return el.querySelector(":scope > [data-testid]")?.getAttribute("data-testid") ?? null;
}

const ON_LOGS = { x: 450, y: 140 };
const ON_REMOTE_FILE = { x: 450, y: 110 };
const ON_REMOTE_EMPTY = { x: 450, y: 500 };
const ON_DOCS = { x: 50, y: 140 };
const ON_LOCAL_EMPTY = { x: 50, y: 500 };
const DROPPED = "/Users/me/Desktop/new.txt";

/** Send one OS drag-drop event (Finder / Explorer) to every listener. */
async function fire(type: string, position: { x: number; y: number }, paths = [DROPPED]) {
  expect(dragDrop.handlers.length).toBeGreaterThan(0);
  await act(async () => {
    for (const handler of dragDrop.handlers) handler({ payload: { type, paths, position } });
  });
  await flush();
}

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
/** Where each upload through the pane copy path went: `[from, destDir, source paths]`. */
const uploads = () =>
  engine.copyBetweenPanes.mock.calls.map(([req]) => [
    req.from,
    req.destDir,
    req.entries.map((e: FileEntry) => e.path),
  ]);
const localCopies = () =>
  vi
    .mocked(invoke)
    .mock.calls.filter(([c]) => c === "local_copy_start")
    .map(([, a]) => (a as { destPath: string }).destPath);

beforeEach(async () => {
  vi.clearAllMocks();
  dragDrop.handlers = [];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  api.getHomeDir.mockResolvedValue("/home/me");
  api.localStat.mockRejectedValue(new Error("not found"));
  api.localListDir.mockResolvedValue(LOCAL);
  api.sessionListFiles.mockResolvedValue(REMOTE);
  api.sessionSupportsTransferQueue.mockResolvedValue(true);
  engine.copyBetweenPanes.mockResolvedValue(true);
  useFileBookmarksStore.setState({ bookmarks: [], loaded: true });
  useAppStore.setState({
    tabContent: { [sshTab.id]: sshTab },
    connectionTypes: [
      { typeId: "ssh", capabilities: { fileBrowser: true } },
    ] as unknown as ReturnType<typeof useAppStore.getState>["connectionTypes"],
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const id = layoutId(this);
    const rect = id ? LAYOUT[id] : undefined;
    return rect ? new DOMRect(...rect) : new DOMRect(0, 0, 0, 0);
  });
  await lifecycle("connected");
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("TransferView — files dropped from Finder or Explorer (#8999)", () => {
  it("uploads a drop on a remote folder row into that folder, naming it in the overlay", async () => {
    await render();
    await fire("enter", ON_LOGS);

    expect(byTestId(`${PREFIX}-row-logs`).getAttribute("data-drop-highlight")).toBe("valid");
    const overlay = byTestId(`${PREFIX}-drag-overlay`);
    expect(overlay.textContent).toBe("Drop to upload to logs on build.example.com (SFTP)");
    expect(overlay.className).toContain("file-browser__drag-overlay--folder");
    // Only the pane under the pointer shows the overlay.
    expect(byTestId("transfer-pane-local-drag-overlay")).toBeNull();

    await fire("drop", ON_LOGS);
    expect(uploads()).toEqual([["local", "/srv/app/logs", [DROPPED]]]);
    expect(byTestId(`${PREFIX}-drag-overlay`)).toBeNull();
  });

  it("uploads a drop off a folder row into the folder shown", async () => {
    await render();
    await fire("enter", ON_LOGS);
    await fire("over", ON_REMOTE_FILE);

    expect(byTestId(`${PREFIX}-row-logs`).hasAttribute("data-drop-highlight")).toBe(false);
    expect(byTestId(`${PREFIX}-drag-overlay`).textContent).toBe(
      "Drop to upload to app on build.example.com (SFTP)"
    );

    await fire("drop", ON_REMOTE_EMPTY);
    expect(uploads()).toEqual([["local", "/srv/app", [DROPPED]]]);
  });

  it("refuses a drop while the link is down, says why, and uploads nothing", async () => {
    await render();
    await lifecycle("reconnecting");
    await fire("enter", ON_LOGS);

    const overlay = byTestId(`${PREFIX}-drag-overlay`);
    expect(overlay.getAttribute("data-refused")).toBe("true");
    expect(byTestId(`${PREFIX}-drag-overlay-refusal`).textContent).toBe(
      "Reconnecting to build.example.com… Changes wait until it is back."
    );
    expect(byTestId(`${PREFIX}-row-logs`).getAttribute("data-drop-highlight")).toBe("invalid");

    await fire("drop", ON_LOGS);
    expect(engine.copyBetweenPanes).not.toHaveBeenCalled();
  });

  it("copies a drop on the local pane into the folder under the pointer, else the folder shown", async () => {
    await render();
    await fire("enter", ON_DOCS);
    expect(byTestId("transfer-pane-local-drag-overlay").textContent).toBe("Drop to copy to docs");
    await fire("drop", ON_DOCS);
    await fire("enter", ON_LOCAL_EMPTY);
    await fire("drop", ON_LOCAL_EMPTY);

    expect(localCopies()).toEqual(["/home/me/docs/new.txt", "/home/me/new.txt"]);
    expect(engine.copyBetweenPanes).not.toHaveBeenCalled();
  });

  it("still copies into the local pane while the remote link is down", async () => {
    await render();
    await lifecycle("reconnecting");
    await fire("enter", ON_DOCS);
    expect(byTestId("transfer-pane-local-row-docs").getAttribute("data-drop-highlight")).toBe(
      "valid"
    );
    await fire("drop", ON_DOCS);
    expect(localCopies()).toEqual(["/home/me/docs/new.txt"]);
  });
});
