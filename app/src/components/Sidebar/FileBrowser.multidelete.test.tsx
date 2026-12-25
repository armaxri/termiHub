/**
 * Regression tests for file multi-delete outcome reporting (#1394) and the
 * local Trash (#8802).
 *
 * The multi-delete path must settle every item so a partial failure never
 * hides which items actually deleted, and it must surface the per-item
 * outcome via the shared toast API ("Couldn't delete M items — <names> (N items deleted)").
 * A single-delete failure must likewise be surfaced (error toast) instead of
 * failing silently. On this computer Delete moves to the Trash without a
 * question; "Delete permanently…" asks first, and so does an item the Trash
 * could not take, with the reason.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { fakeBackend, type CommandHandlers, type FakeBackend } from "@/test/fakeBackend";
import { FILE_BROWSER_MOUNT, LOCAL_FILE_ACTIONS_OK, trashReceipt } from "@/test/fileBrowserBackend";
import type { FileEntry } from "@/types/generated/FileEntry";
import { useAppStore } from "@/store/appStore";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { FileBrowser } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import { seedLayoutState } from "@/test/layoutState";

const toastSuccess = vi.fn();
const toastError = vi.fn();
const toastInfo = vi.fn();

// Mock the Toast module itself (not the @/components/ui barrel) so the toast
// calls made from FileBrowser are captured regardless of import path.
vi.mock("@/components/ui/Toast", async () => {
  const actual =
    await vi.importActual<typeof import("@/components/ui/Toast")>("@/components/ui/Toast");
  return {
    ...actual,
    toast: {
      success: (...args: unknown[]) => toastSuccess(...args),
      error: (...args: unknown[]) => toastError(...args),
      failure: (f: ToastFailure) => failureTo(toastError, f),
      info: (...args: unknown[]) => toastInfo(...args),
      loading: vi.fn(),
      dismiss: vi.fn(),
    },
  };
});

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

vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    getHomeDir: vi.fn(() => Promise.resolve("/home/test")),
  };
});

let backend: FakeBackend;

/** Install the typed fake backend (#6151) with the browser's mount calls under `handlers`. */
function installBackend(handlers: CommandHandlers): FakeBackend {
  backend = fakeBackend({ ...FILE_BROWSER_MOUNT, ...LOCAL_FILE_ACTIONS_OK, ...handlers });
  return backend;
}

let container: HTMLDivElement;
let root: Root;

const file = (name: string): FileEntry => ({
  name,
  path: `/home/${name}`,
  isDirectory: false,
  size: 1,
  modified: "",
  permissions: null,
  writable: null,
});

const entries = [file("a.txt"), file("b.txt"), file("c.txt")];

function makeTab(overrides: Partial<TerminalTab>): TerminalTab {
  return {
    id: "tab-1",
    sessionId: "sess-1",
    title: "Test Tab",
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "panel-1",
    isActive: true,
    ...overrides,
  };
}

function setActiveTab(tab: TerminalTab) {
  const panel: LeafPanel = { type: "leaf", id: tab.panelId, tabs: [tab], activeTabId: tab.id };
  seedLayoutState({ activePanelId: tab.panelId, rootPanel: panel });
}

async function renderLocal() {
  setActiveTab(makeTab({ connectionType: "local", config: { type: "local", config: {} } }));
  useAppStore.setState({ sidebarView: "files", tabCwds: { "tab-1": "/home" } });
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <FileBrowser />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

function row(name: string): HTMLElement {
  return container.querySelector(`[data-testid="file-row-${name}"]`) as HTMLElement;
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

setupFileBrowsersRegion();
// Size the virtualized list so its rows mount under jsdom.
setupVirtualListSizing();

describe("FileBrowser — multi-delete outcome reporting (#1394)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    toastSuccess.mockClear();
    toastError.mockClear();
    toastInfo.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("reports surviving deletions and lists failures when a batch partially fails", async () => {
    // b.txt fails to delete; a.txt and c.txt succeed.
    installBackend({
      local_list_dir: () => entries,
      local_delete: ({ path }) => {
        if (path === "/home/b.txt") throw new Error("permission denied");
      },
    });

    await renderLocal();

    // Select all three rows.
    await act(async () => {
      row("a.txt").click();
    });
    await act(async () => {
      row("b.txt").dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });
    await act(async () => {
      row("c.txt").dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });

    // Open the context menu on a selected row and trigger the multi-delete.
    await act(async () => {
      row("b.txt").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await act(async () => {
      q("multi-select-delete-permanently").click();
    });

    // The confirm says it is permanent, names the items and that there is no
    // undo (#7100, #8802).
    const dialog = q("confirm-delete-dialog");
    expect(dialog.textContent).toContain("Permanently delete 3 items?");
    expect(dialog.textContent).toContain(
      "a.txt, b.txt and c.txt. They skip the Trash, so this cannot be undone."
    );
    expect(q("confirm-delete-confirm").textContent).toBe("Delete permanently");
    expect(dialog.textContent).not.toContain("Confirm delete");

    // Confirm the destructive-action dialog.
    await act(async () => {
      q("confirm-delete-confirm").click();
    });
    await flushAsync();

    // All three deletes were attempted (Promise.allSettled, not Promise.all).
    const deleteCalls = backend.callsTo("local_delete");
    expect(deleteCalls).toHaveLength(3);

    // A single summary error toast reports the two successes and names the failure.
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
    const message = String(toastError.mock.calls[0][0]);
    expect(message).toMatch(/^Couldn't delete 1 item — .*\(2 items deleted\)$/);
    expect(message).toContain("b.txt");
  });

  it("raises no toast when every item in the batch deletes (#5859)", async () => {
    installBackend({
      local_list_dir: () => entries,
    });

    await renderLocal();

    await act(async () => {
      row("a.txt").click();
    });
    await act(async () => {
      row("b.txt").dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });

    await act(async () => {
      row("a.txt").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await act(async () => {
      q("multi-select-delete-permanently").click();
    });
    await act(async () => {
      q("confirm-delete-confirm").click();
    });
    await flushAsync();

    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("surfaces a single-delete failure via an error toast instead of failing silently", async () => {
    installBackend({
      local_list_dir: () => entries,
      local_delete: ({ path }) => {
        if (path === "/home/a.txt") throw new Error("permission denied");
      },
    });

    await renderLocal();

    await act(async () => {
      row("a.txt").click();
    });

    // Single-selection context menu → delete.
    await act(async () => {
      row("a.txt").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await act(async () => {
      q("context-file-delete-permanently").click();
    });
    await act(async () => {
      q("confirm-delete-confirm").click();
    });
    await flushAsync();

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(String(toastError.mock.calls[0][0])).toContain("a.txt");
  });

  /** Select `names` (click the first, Ctrl+click the rest) and open the multi-select menu. */
  async function selectAndOpenMenu(names: string[]) {
    await act(async () => {
      row(names[0]).click();
    });
    for (const name of names.slice(1)) {
      await act(async () => {
        row(name).dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
      });
    }
    await act(async () => {
      row(names[0]).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
  }

  it("moves the selection to the Trash without asking (#8802)", async () => {
    installBackend({ local_list_dir: () => entries });
    await renderLocal();
    await selectAndOpenMenu(["a.txt", "b.txt"]);

    expect(q("multi-select-delete").textContent).toContain("Move to Trash (2 items)");
    expect(q("multi-select-delete-permanently").textContent).toContain(
      "Delete permanently… (2 items)"
    );
    await act(async () => {
      q("multi-select-delete").click();
    });
    await flushAsync();

    expect(q("confirm-delete-dialog")).toBeNull();
    expect(backend.callsTo("local_move_to_trash").map((c) => c.path)).toEqual([
      "/home/a.txt",
      "/home/b.txt",
    ]);
    expect(backend.callsTo("local_delete")).toHaveLength(0);
    // The rows going away are the feedback (#5859).
    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("offers Undo for the move, which puts the items back (#8812)", async () => {
    installBackend({ local_list_dir: () => entries });
    await renderLocal();
    await selectAndOpenMenu(["a.txt", "b.txt"]);
    await act(async () => {
      q("multi-select-delete").click();
    });
    await flushAsync();

    expect(toastInfo).toHaveBeenCalledTimes(1);
    const [message, options] = toastInfo.mock.calls[0] as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    expect(message).toBe("Moved 2 items to the Trash");
    expect(options.action.label).toBe("Undo");
    expect(backend.callsTo("local_restore_from_trash")).toHaveLength(0);

    await act(async () => {
      options.action.onClick();
    });
    await flushAsync();
    expect(backend.callsTo("local_restore_from_trash").map((c) => c.receipt.path)).toEqual([
      "/home/a.txt",
      "/home/b.txt",
    ]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("reports which items the Trash refused and how many went", async () => {
    installBackend({
      local_list_dir: () => entries,
      local_move_to_trash: ({ path }) => {
        if (path === "/home/b.txt") throw { code: "permission_denied", message: "denied" };
        return trashReceipt(path);
      },
    });
    await renderLocal();
    await selectAndOpenMenu(["a.txt", "b.txt", "c.txt"]);
    await act(async () => {
      q("multi-select-delete").click();
    });
    await flushAsync();

    expect(backend.callsTo("local_move_to_trash")).toHaveLength(3);
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(String(toastError.mock.calls[0][0])).toBe(
      "Couldn't move 1 item to the Trash — b.txt (2 items moved)"
    );
    expect(q("confirm-delete-dialog")).toBeNull();
  });

  it("offers a permanent delete, with the reason, for what the Trash can't take", async () => {
    installBackend({
      local_list_dir: () => entries,
      local_move_to_trash: ({ path }) => {
        if (path === "/home/b.txt") {
          throw {
            code: "not_supported",
            message: "The Trash isn't available here (no trash on this volume).",
          };
        }
        return trashReceipt(path);
      },
    });
    await renderLocal();
    await selectAndOpenMenu(["a.txt", "b.txt"]);
    await act(async () => {
      q("multi-select-delete").click();
    });
    await flushAsync();

    // a.txt went to the Trash; only b.txt is offered for a permanent delete.
    const dialog = q("confirm-delete-dialog");
    expect(dialog.textContent).toContain("Permanently delete “b.txt”?");
    expect(dialog.textContent).toContain(
      "The Trash isn't available here (no trash on this volume). " +
        "It skips the Trash, so this cannot be undone."
    );
    expect(toastError).not.toHaveBeenCalled();
    await act(async () => {
      q("confirm-delete-confirm").click();
    });
    await flushAsync();
    expect(backend.callsTo("local_delete").map((c) => c.path)).toEqual(["/home/b.txt"]);
  });

  it("deletes nothing when the permanent-delete fallback is cancelled", async () => {
    installBackend({
      local_list_dir: () => entries,
      local_move_to_trash: () => {
        throw { code: "not_supported", message: "The Trash isn't available here." };
      },
    });
    await renderLocal();
    await act(async () => {
      row("a.txt").click();
    });
    await act(async () => {
      row("a.txt").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await act(async () => {
      q("context-file-delete").click();
    });
    await flushAsync();
    await act(async () => {
      q("confirm-delete-cancel").click();
    });
    await flushAsync();
    expect(backend.callsTo("local_delete")).toHaveLength(0);
  });
});
