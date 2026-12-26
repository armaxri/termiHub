/**
 * A row drag in the transfer view while the remote link is down or
 * reconnecting (#8997): every drop copies into or out of the remote pane, so
 * the shared drag chip says the refusal and its reason with the "no" sign, the
 * folder under the pointer draws the refused look instead of the copy-into
 * one, and the release copies nothing. Driven through the REAL dnd-kit
 * PointerSensor and the test bridge's `dragTo` gesture, with the layout
 * stubbed per testid (jsdom has none).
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
import { dispatchCommand, type BridgeDeps } from "@/testbridge/dispatcher";
import type { DragObservations } from "@/testbridge/protocol";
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

/**
 * Run the bridge's `dragTo` OUTSIDE `act()` (which would hold dnd-kit's
 * drag-start render until the gesture is over), then let the release settle.
 */
async function dragTo(from: string, to: string, observe: string[]): Promise<DragObservations> {
  const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const prev = g.IS_REACT_ACT_ENVIRONMENT;
  g.IS_REACT_ACT_ENVIRONMENT = false;
  let res;
  try {
    res = await dispatchCommand({ action: "dragTo", fromTestId: from, toTestId: to, observe }, {
      root: document,
    } as unknown as BridgeDeps);
  } finally {
    g.IS_REACT_ACT_ENVIRONMENT = prev;
  }
  expect(res.ok).toBe(true);
  await flush();
  return (res.value ?? {}) as DragObservations;
}

const CHIP = "transfer-view-drag-chip";

beforeEach(async () => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  api.getHomeDir.mockResolvedValue("/home/me");
  api.localListDir.mockResolvedValue([entry("/home/me/b.txt")]);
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

describe("TransferView — a row drag while the remote link is down (#8997)", () => {
  it("offers the copy into a remote folder while the link is up", async () => {
    await render();
    const seen = await dragTo("transfer-pane-local-row-b.txt", `${PREFIX}-row-logs`, [
      CHIP,
      `${PREFIX}-row-logs`,
    ]);
    expect(seen[CHIP].text).toBe("Copy “b.txt” into “logs”");
    expect(seen[`${PREFIX}-row-logs`].attributes["data-drop-highlight"]).toBe("valid");
    expect(engine.copyBetweenPanes).toHaveBeenCalled();
  });

  it("refuses a drag into a remote folder while reconnecting, with the reason", async () => {
    await render();
    await lifecycle("reconnecting");
    const seen = await dragTo("transfer-pane-local-row-b.txt", `${PREFIX}-row-logs`, [
      CHIP,
      `${PREFIX}-row-logs`,
    ]);

    expect(seen[CHIP].text).toBe(
      "Reconnecting to build.example.com… Changes wait until it is back."
    );
    expect(seen[CHIP].attributes["data-refused"]).toBe("true");
    expect(seen[CHIP].attributes.class).toContain("ui-drag-preview--refused");
    // The folder draws the refused look, not the copy-into one.
    expect(seen[`${PREFIX}-row-logs`].attributes["data-drop-highlight"]).toBe("invalid");
    expect(engine.copyBetweenPanes).not.toHaveBeenCalled();
  });

  it("refuses a drag out of the remote pane while the link is lost, with the reason", async () => {
    await render();
    await lifecycle("failed", { error: "timed out" });
    const seen = await dragTo(`${PREFIX}-row-a.txt`, "transfer-pane-local", [
      CHIP,
      "transfer-pane-local",
    ]);

    expect(seen[CHIP].text).toBe(
      "The connection to build.example.com was lost. Reconnect to make changes."
    );
    expect(seen[CHIP].attributes["data-refused"]).toBe("true");
    expect(engine.copyBetweenPanes).not.toHaveBeenCalled();
  });
});
