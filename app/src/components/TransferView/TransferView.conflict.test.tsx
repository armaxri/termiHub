/**
 * The transfer view's name clashes (#8039): a copy onto a name that exists in
 * the other pane asks the file browser's shared conflict question — Replace,
 * Keep both or Skip, one question for several files with a per-item choice —
 * and only a confirmed Replace writes over a file (#7734).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, type ComponentProps } from "react";
import { createRoot, Root } from "react-dom/client";
import type * as DndCore from "@dnd-kit/core";
import type { FileEntry } from "@/types/connection";
import type { TransferEntry } from "@/types/transfer";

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

const platform = vi.hoisted(() => ({ mac: false }));
vi.mock("@/utils/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/platform")>();
  return { ...actual, isMac: () => platform.mac || actual.isMac() };
});

const engine = vi.hoisted(() => ({
  copyBetweenPanes: vi.fn(),
  probeKeepsRawNames: vi.fn(async () => false),
}));
vi.mock("@/services/paneTransfer", () => engine);

const transfers = vi.hoisted(() => ({ queue: {} as Record<string, TransferEntry> }));
vi.mock("@/store/useProjectedTransfers", () => ({
  useProjectedTransfers: () => ({ queue: transfers.queue }),
}));
vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({ remoteAgents: [] }),
}));
const controls = vi.hoisted(() => ({
  handlePause: vi.fn(),
  handleResume: vi.fn(),
  handleCancel: vi.fn(),
  handleRetry: vi.fn(),
}));
vi.mock("@/hooks/useTransferControls", () => ({ useTransferControls: () => controls }));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendDurableInfo: vi.fn() }));
const bookmarksApi = vi.hoisted(() => ({
  listFileBookmarks: vi.fn(),
  addFileBookmark: vi.fn(),
  renameFileBookmark: vi.fn(),
  removeFileBookmark: vi.fn(),
  onFileBookmarksRekeyed: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/services/fileBookmarksApi", () => bookmarksApi);

let dndProps: ComponentProps<typeof DndCore.DndContext> | null = null;
vi.mock("@dnd-kit/core", async () => {
  const actual = await vi.importActual<typeof DndCore>("@dnd-kit/core");
  return {
    ...actual,
    DndContext: (props: ComponentProps<typeof actual.DndContext>) => {
      dndProps = props;
      return <actual.DndContext {...props} />;
    },
  };
});

import { TooltipProvider } from "@/components/ui";
import { setupVirtualListSizing } from "@/test/virtualListSize";

// The pane rows are virtualized (#6643): give the list a viewport under jsdom.
setupVirtualListSizing({
  listClass: "transfer-pane__list",
  innerClass: "transfer-pane__list-inner",
  height: 600,
});
import { useAppStore } from "@/store/appStore";
import { useFileBookmarksStore } from "@/store/fileBookmarksStore";
import type { TabContent, TransferViewMeta } from "@/types/terminal";
import { TransferView } from "./TransferView";

let container: HTMLDivElement;
let root: Root;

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

const LOCAL: Record<string, FileEntry[]> = {
  "/home/me": [entry("/home/me/docs", true), entry("/home/me/a.txt"), entry("/home/me/b.txt")],
  "/home/me/docs": [entry("/home/me/docs/inner.md")],
  "/home": [entry("/home/me", true)],
};
const REMOTE: Record<string, FileEntry[]> = {
  "~": [entry("/srv/app/a.txt"), entry("/srv/app/logs", true)],
  "/srv/app": [entry("/srv/app/a.txt"), entry("/srv/app/logs", true)],
};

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

async function render(meta: TransferViewMeta) {
  await act(async () => {
    root.render(
      <TooltipProvider>
        <TransferView meta={meta} isVisible={true} />
      </TooltipProvider>
    );
  });
  await flush();
}

async function click(testId: string, init: MouseEventInit = {}) {
  const el = q(testId) as HTMLElement;
  expect(el).not.toBeNull();
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });
  await flush();
}

const sshTab = {
  id: "tab-ssh",
  sessionId: "s1",
  title: "prod",
  connectionType: "ssh",
  contentType: "terminal",
  config: { type: "ssh", config: { host: "prod" } },
} as TabContent;

beforeEach(() => {
  vi.clearAllMocks();
  dndProps = null;
  transfers.queue = {};
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  api.getHomeDir.mockResolvedValue("/home/me");
  api.localListDir.mockImplementation(async (p: string) => LOCAL[p] ?? []);
  api.sessionListFiles.mockImplementation(async (_s: string, p: string) => REMOTE[p] ?? []);
  api.sessionSupportsTransferQueue.mockResolvedValue(true);
  engine.copyBetweenPanes.mockResolvedValue(true);
  bookmarksApi.listFileBookmarks.mockResolvedValue([]);
  useFileBookmarksStore.setState({ bookmarks: [], loaded: true });
  useAppStore.setState({
    tabContent: { [sshTab.id]: sshTab },
    connectionTypes: [
      { typeId: "ssh", capabilities: { fileBrowser: true } },
    ] as unknown as ReturnType<typeof useAppStore.getState>["connectionTypes"],
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

/** Drop `entries` from the `from` pane onto `destDir` in the other pane. */
async function drop(from: "local" | "remote", entries: FileEntry[], destDir: string) {
  const to = from === "local" ? "remote" : "local";
  await act(async () => {
    dndProps?.onDragEnd?.({
      active: { data: { current: { type: "file-entries", origin: from, entries } } },
      over: { data: { current: { type: "file-dest", origin: to, destDir } } },
    } as unknown as DndCore.DragEndEvent);
  });
  await flush();
}

/** The copies the engine ran: which entries, under what name, replacing or not. */
function copies() {
  return engine.copyBetweenPanes.mock.calls.map(([req]) => ({
    names: (req as { entries: FileEntry[] }).entries.map((e) => e.name),
    destNames: (req as { destNames?: Record<string, string> }).destNames,
    overwrite: (req as { overwrite?: boolean }).overwrite ?? false,
  }));
}

const dialog = () => q("file-move-conflict-dialog");

describe("TransferView name clashes (#8039)", () => {
  it("asks the shared conflict question: Replace, Keep both or Skip", async () => {
    await render({ remoteTabId: "tab-ssh" });
    await click("transfer-pane-local-row-a.txt");
    await click("transfer-view-copy-to-remote");
    expect(engine.copyBetweenPanes).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain("Copy and replace?");
    expect(dialog()?.textContent).toContain("“a.txt” already exists in “app”");
    expect(q("file-move-conflict-confirm")?.textContent).toBe("Copy and replace");
    expect(q("file-move-conflict-alternate")?.textContent).toBe("Keep both");
    expect(q("file-move-conflict-cancel")?.textContent).toBe("Skip");
    // The transfer view's own prompt is gone.
    expect(q("transfer-view-replace-dialog")).toBeNull();
  });

  it("replaces only on a confirmed Replace (#7734)", async () => {
    await render({ remoteTabId: "tab-ssh" });
    await click("transfer-pane-local-row-a.txt");
    await click("transfer-view-copy-to-remote");
    await click("file-move-conflict-confirm");
    expect(copies()).toEqual([{ names: ["a.txt"], destNames: undefined, overwrite: true }]);
    expect(dialog()).toBeNull();
  });

  it("keeps both by copying under a free name, never over the file", async () => {
    await render({ remoteTabId: "tab-ssh" });
    await click("transfer-pane-local-row-a.txt");
    await click("transfer-view-copy-to-remote");
    await click("file-move-conflict-alternate");
    expect(copies()).toEqual([
      { names: ["a.txt"], destNames: { "/home/me/a.txt": "a (1).txt" }, overwrite: false },
    ]);
  });

  it("skips: nothing is copied", async () => {
    await render({ remoteTabId: "tab-ssh" });
    await click("transfer-pane-local-row-a.txt");
    await click("transfer-view-copy-to-remote");
    await click("file-move-conflict-cancel");
    expect(engine.copyBetweenPanes).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  it("asks once for several clashes and replaces them all", async () => {
    api.sessionListFiles.mockImplementation(async () => [
      entry("/srv/app/a.txt"),
      entry("/srv/app/b.txt"),
    ]);
    await render({ remoteTabId: "tab-ssh" });
    const local = LOCAL["/home/me"];
    await drop("local", local, "/srv/app");
    expect(dialog()?.textContent).toContain("Some items already exist");
    expect(dialog()?.textContent).toContain("2 of 3 items already exist in “app”");
    await click("file-batch-conflict-replace");
    await click("file-move-conflict-confirm");
    expect(copies()).toEqual([
      { names: ["docs"], destNames: undefined, overwrite: false },
      { names: ["a.txt"], destNames: undefined, overwrite: true },
      { names: ["b.txt"], destNames: undefined, overwrite: true },
    ]);
  });

  it("asks per item, and 'Do the same for the rest' answers the others", async () => {
    api.sessionListFiles.mockImplementation(async () => [
      entry("/srv/app/a.txt"),
      entry("/srv/app/b.txt"),
    ]);
    await render({ remoteTabId: "tab-ssh" });
    await drop("local", LOCAL["/home/me"], "/srv/app");
    await click("file-batch-conflict-per-item");
    await click("file-move-conflict-confirm");
    expect(dialog()?.textContent).toContain("Conflict 1 of 2");
    expect(dialog()?.textContent).toContain("“a.txt” already exists in “app”");
    await click("file-move-conflict-apply-to-rest");
    await click("file-move-conflict-skip");
    // Only the name that was free is copied; both clashes are skipped.
    expect(copies()).toEqual([{ names: ["docs"], destNames: undefined, overwrite: false }]);
    expect(dialog()).toBeNull();
  });

  it("asks about Readme.md under the README.md that is there on a Mac (#7728)", async () => {
    platform.mac = true;
    try {
      api.sessionListFiles.mockImplementation(async () => [entry("/srv/app/Readme.md")]);
      api.localListDir.mockImplementation(async () => [entry("/home/me/README.md")]);
      await render({ remoteTabId: "tab-ssh" });
      await drop("remote", [entry("/srv/app/Readme.md")], "/home/me");
      expect(engine.copyBetweenPanes).not.toHaveBeenCalled();
      expect(dialog()?.textContent).toContain("“README.md” already exists in “me”");
      await click("file-move-conflict-confirm");
      // The confirmed download lands on the file that is there, by its name.
      expect(engine.copyBetweenPanes).toHaveBeenCalledWith(
        expect.objectContaining({
          from: "remote",
          destNames: { "/srv/app/Readme.md": "README.md" },
          overwrite: true,
        })
      );
    } finally {
      platform.mac = false;
    }
  });

  it("asks before replacing an item in the folder row dropped on (#6643)", async () => {
    await render({ remoteTabId: "tab-ssh" });
    await drop("remote", [entry("/srv/app/inner.md")], "/home/me/docs");
    expect(engine.copyBetweenPanes).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain("“inner.md” already exists in “docs”");
  });

  it("names only the folder of a long destination path, the path on its own line (#10185)", async () => {
    const deep = "/home/me/projects/termihub/tests/system/artifacts/product-run/20261217T111746Z";
    api.localListDir.mockImplementation(async (p: string) =>
      p === deep ? [entry(`${deep}/report.txt`)] : (LOCAL[p] ?? [])
    );
    await render({ remoteTabId: "tab-ssh" });
    await drop("remote", [entry("/srv/app/report.txt")], deep);
    const wrap = dialog()?.querySelector(".ui-wrap-token");
    expect(wrap?.textContent).toContain("already exists in “20261217T111746Z”");
    expect(wrap?.textContent).not.toContain(deep);
    const path = dialog()?.querySelector('[data-testid="file-move-conflict-path"]');
    expect(path?.textContent).toBe(deep);
  });
});
