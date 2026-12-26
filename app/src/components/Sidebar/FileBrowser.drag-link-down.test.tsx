/**
 * A drag into the sidebar file browser while the session's link is down or
 * reconnecting (#8997): the shared drag chip says the refusal and its reason
 * with the "no" sign, the folder under the pointer draws the refused look
 * instead of the move-into one, and a Finder or Explorer drag shows the same
 * refusal in the drop overlay and uploads nothing. Row drags go through the
 * REAL dnd-kit PointerSensor and the test bridge's `dragTo` gesture; OS drags
 * through the window's drag-drop events. The layout is stubbed per testid.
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
import { flushAsync } from "@/test/flushAsync";
import { FileBrowser } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import type { FileEntry } from "@/types/connection";
import { seedLayoutState } from "@/test/layoutState";
import { dispatchCommand, type BridgeDeps } from "@/testbridge/dispatcher";
import type { DragObservations } from "@/testbridge/protocol";

type DragDropHandler = (event: {
  payload: { type: string; paths?: string[]; position?: { x: number; y: number } };
}) => void;
let dragDropHandler: DragDropHandler | null = null;

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onDragDropEvent: vi.fn((handler: DragDropHandler) => {
      dragDropHandler = handler;
      return Promise.resolve(vi.fn());
    }),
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

function entry(name: string, isDirectory: boolean): FileEntry {
  return {
    name,
    path: `/srv/${name}`,
    isDirectory,
    size: isDirectory ? 0 : 3,
    modified: "",
    permissions: null,
    writable: null,
    isSymlink: false,
    linkTarget: null,
  } as FileEntry;
}

const ENTRIES = [entry("projects", true), entry("notes.txt", false)];

/** Viewport rects per testid: the browser, and its rows stacked inside it. */
const LAYOUT: Record<string, [left: number, top: number, width: number, height: number]> = {
  "file-row-projects": [0, 100, 280, 28],
  "file-row-notes.txt": [0, 128, 280, 28],
};
const ON_PROJECTS = { x: 50, y: 110 };

/** The testid an element is laid out by: its own, or its row button's. */
function layoutId(el: Element): string | null {
  const own = el.getAttribute("data-testid");
  if (own) return own;
  return el.querySelector(":scope > [data-testid]")?.getAttribute("data-testid") ?? null;
}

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
let viewVersion = 0;

function el(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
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
  await act(async () => {
    await flushAsync();
  });
  return (res.value ?? {}) as DragObservations;
}

/** Fire a window drag-drop event of a Finder / Explorer drag. */
async function osDrag(type: string, position: { x: number; y: number }) {
  expect(dragDropHandler).not.toBeNull();
  await act(async () => {
    dragDropHandler!({ payload: { type, paths: ["/Users/me/new.txt"], position } });
  });
  await flushAsync();
}

/** The calls that would change something: anything but listing and probing. */
const changes = () =>
  backend.calls
    .map((c) => c.command)
    .filter((c) => !/list|stat|capabilit|bookmark|exec|queue|watch/.test(c));

const CHIP = "file-browser-drag-chip";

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
  dragDropHandler = null;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.classList.contains("file-browser")) return new DOMRect(0, 0, 300, 600);
    const id = layoutId(this);
    const rect = id ? LAYOUT[id] : undefined;
    return rect ? new DOMRect(...rect) : new DOMRect(0, 0, 0, 0);
  });
  // Not strict: the link-up control releases a real move; `changes()` says
  // what else was asked.
  backend = fakeBackend(
    {
      ...FILE_BROWSER_MOUNT,
      session_has_exec_capability: () => true,
      session_list_files: () => ENTRIES,
    },
    { strict: false }
  );
  await lifecycle("connected");
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const RECONNECTING = "Reconnecting to build.example.com… Changes wait until it is back.";
const LOST = "The connection to build.example.com was lost. Reconnect to make changes.";

describe("FileBrowser — a drag while the session's link is down (#8997)", () => {
  it("offers the move into a folder while the link is up", async () => {
    await renderSshBrowser();
    const seen = await dragTo("file-row-notes.txt", "file-row-projects", [
      CHIP,
      "file-row-projects",
    ]);
    expect(seen[CHIP].text).toContain("Move “notes.txt” into “projects”");
    expect(seen["file-row-projects"].attributes["data-drop-highlight"]).toBe("valid");
  });

  it("refuses a row drag over a folder while reconnecting, with the reason", async () => {
    await renderSshBrowser();
    await lifecycle("reconnecting");
    const seen = await dragTo("file-row-notes.txt", "file-row-projects", [
      CHIP,
      "file-row-projects",
    ]);

    expect(seen[CHIP].text).toBe(RECONNECTING);
    expect(seen[CHIP].attributes["data-refused"]).toBe("true");
    expect(seen[CHIP].attributes.class).toContain("ui-drag-preview--refused");
    // The folder draws the refused look, not the move-into one.
    expect(seen["file-row-projects"].attributes["data-drop-highlight"]).toBe("invalid");
    expect(changes()).toEqual([]);
  });

  it("refuses a row drag over a folder while the link is lost, with the reason", async () => {
    await renderSshBrowser();
    await lifecycle("failed", { error: "timed out" });
    const seen = await dragTo("file-row-notes.txt", "file-row-projects", [CHIP]);
    expect(seen[CHIP].text).toBe(LOST);
    expect(seen[CHIP].attributes["data-refused"]).toBe("true");
  });

  it("shows the refusal in the OS-drop overlay and uploads nothing", async () => {
    await renderSshBrowser();
    await lifecycle("failed", { error: "timed out" });
    backend.clearCalls();

    await osDrag("enter", ON_PROJECTS);
    const overlay = el("file-browser-drag-overlay")!;
    expect(overlay).not.toBeNull();
    expect(overlay.getAttribute("data-refused")).toBe("true");
    // The drag chip's refused look and reason, not "Drop to upload to …".
    const refusal = el("file-browser-drag-overlay-refusal")!;
    expect(refusal.textContent).toBe(LOST);
    expect(refusal.className).toContain("ui-drag-preview--refused");
    expect(overlay.textContent).not.toContain("Drop to upload");
    expect(el("file-row-projects")?.getAttribute("data-drop-highlight")).toBe("invalid");

    await osDrag("drop", ON_PROJECTS);
    expect(changes()).toEqual([]);
    expect(el("file-browser-drag-overlay")).toBeNull();
  });
});
