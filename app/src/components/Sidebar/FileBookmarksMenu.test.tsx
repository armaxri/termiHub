/**
 * File-browser bookmarks sub-menu + manage dialog (#3558, #8328): add the
 * current folder, jump to a bookmark, rename and remove — all scoped to the
 * current connection and routed through the backend-owned store. Driven the
 * way production uses it: a "Bookmarks ▸" sub-menu of the "…" drop-down, with
 * the manage dialog owned by the caller.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";
import { tooltipOf } from "@/test/tooltip";
import { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import type { FileBookmark } from "@/types/fileBookmark";

const api = vi.hoisted(() => ({
  listFileBookmarks: vi.fn(),
  addFileBookmark: vi.fn(),
  renameFileBookmark: vi.fn(),
  removeFileBookmark: vi.fn(),
  onFileBookmarksRekeyed: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/services/fileBookmarksApi", () => api);
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const toastSuccess = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
const toastFailure = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/Toast", async () => {
  const actual =
    await vi.importActual<typeof import("@/components/ui/Toast")>("@/components/ui/Toast");
  return {
    ...actual,
    toast: {
      success: (...args: unknown[]) => toastSuccess(...args),
      error: (...args: unknown[]) => toastError(...args),
      failure: (f: ToastFailure) => {
        toastFailure(f);
        return failureTo(toastError, f);
      },
      info: vi.fn(),
      loading: vi.fn(),
      dismiss: vi.fn(),
    },
  };
});

import {
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  TooltipProvider,
} from "@/components/ui";
import { useFileBookmarksStore } from "@/store/fileBookmarksStore";
import { FileBookmarksManageDialog, FileBookmarksSubmenu } from "./FileBookmarksMenu";
import { bookmarkNameError } from "./FileBookmarksDialog";
import { chooseMenuItem, expectOneRowMenu, pressOnRow, rightClick } from "@/test/rowMenuContract";
import { RAW_DIR, RAW_DIR_SHOWN as RAW_SHOWN } from "@/test/rawAddressFixture";

let container: HTMLDivElement;
let root: Root;

function bookmark(id: string, scope: string, path: string, name = id): FileBookmark {
  return { id, scope, path, name, createdAt: "2026-09-26T00:00:00Z" };
}

function q(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await nextFrame();
  });
}

/** A "…" drop-down hosting the sub-menu, with the manage dialog beside it — as FileBrowser does. */
function Harness({
  scope,
  currentPath,
  onNavigate,
}: {
  scope: string | null;
  currentPath: string;
  onNavigate: (path: string) => void;
}) {
  const [manageOpen, setManageOpen] = useState(false);
  return (
    <>
      <DropdownMenuRoot>
        <DropdownMenuTrigger asChild>
          <button type="button" data-testid="more-trigger">
            …
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent data-testid="more-menu">
          <FileBookmarksSubmenu
            scope={scope}
            currentPath={currentPath}
            onNavigate={onNavigate}
            onManage={() => setManageOpen(true)}
          />
        </DropdownMenuContent>
      </DropdownMenuRoot>
      <FileBookmarksManageDialog
        scope={scope}
        open={manageOpen}
        onOpenChange={setManageOpen}
        onNavigate={onNavigate}
      />
    </>
  );
}

function render(scope: string | null, currentPath = "/srv/app", onNavigate = vi.fn()) {
  act(() => {
    root.render(
      <TooltipProvider>
        <Harness scope={scope} currentPath={currentPath} onNavigate={onNavigate} />
      </TooltipProvider>
    );
  });
  return onNavigate;
}

/** Open the "…" menu, then the Bookmarks sub-menu with ArrowRight on its trigger row. */
async function openMenu() {
  const trigger = q("more-trigger") as HTMLButtonElement;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
    );
  });
  for (let i = 0; i < 20 && !q("file-browser-bookmarks"); i++) await flush();
  const subTrigger = q("file-browser-bookmarks") as HTMLElement;
  expect(subTrigger).not.toBeNull();
  await act(async () => {
    subTrigger.focus();
    subTrigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  for (let i = 0; i < 20 && !q("file-bookmarks-menu"); i++) await flush();
  expect(q("file-bookmarks-menu")).not.toBeNull();
}

async function select(testId: string) {
  const el = q(testId) as HTMLElement;
  expect(el).not.toBeNull();
  await act(async () => {
    el.click();
  });
  await flush();
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  api.listFileBookmarks.mockResolvedValue([]);
  useFileBookmarksStore.setState({
    bookmarks: [
      bookmark("a", "connection:c1", "/var/log", "logs"),
      bookmark("b", "connection:c2", "/etc"),
    ],
    loaded: true,
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("FileBookmarksSubmenu", () => {
  it("lists only the current connection's bookmarks and jumps to one", async () => {
    const onNavigate = render("connection:c1");
    await openMenu();
    expect(q("file-bookmark-item-a")?.textContent).toContain("logs");
    expect(q("file-bookmark-item-b")).toBeNull();
    await select("file-bookmark-item-a");
    expect(onNavigate).toHaveBeenCalledWith("/var/log");
  });

  it("bookmarks the current folder in the current scope", async () => {
    api.addFileBookmark.mockResolvedValue(bookmark("n", "connection:c1", "/srv/app", "app"));
    render("connection:c1", "/srv/app");
    await openMenu();
    await select("file-bookmarks-add");
    expect(api.addFileBookmark).toHaveBeenCalledWith("connection:c1", "/srv/app", undefined);
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(useFileBookmarksStore.getState().bookmarks.some((b) => b.id === "n")).toBe(true);
  });

  it("titles a raw folder's bookmark with its shown path (#7867)", async () => {
    useFileBookmarksStore.setState({
      bookmarks: [bookmark("r", "connection:c1", RAW_DIR, "bad\uFFFD")],
      loaded: true,
    });
    const onNavigate = render("connection:c1");
    await openMenu();
    // Named in the shared tooltip, never a native title (#9874).
    expect(q("file-bookmark-item-r")?.hasAttribute("title")).toBe(false);
    expect(tooltipOf(q("file-bookmark-item-r"))?.split("\n")).toContain(RAW_SHOWN);
    await select("file-bookmark-item-r");
    expect(onNavigate).toHaveBeenCalledWith(RAW_DIR);
  });

  it("offers removing the bookmark when the current folder is bookmarked", async () => {
    api.removeFileBookmark.mockResolvedValue(undefined);
    render("connection:c1", "/var/log");
    await openMenu();
    expect(q("file-bookmarks-add")).toBeNull();
    await select("file-bookmarks-remove-current");
    expect(api.removeFileBookmark).toHaveBeenCalledWith("a");
  });

  it("reports a failed add instead of failing silently", async () => {
    api.addFileBookmark.mockRejectedValue(new Error("limit reached"));
    render("connection:c1", "/srv/app");
    await openMenu();
    await select("file-bookmarks-add");
    expect(toastError).toHaveBeenCalledWith("Couldn't add bookmark — limit reached");
  });

  it("offers Retry on a failed add, which adds the bookmark again (#6903)", async () => {
    api.addFileBookmark.mockRejectedValueOnce(new Error("limit reached"));
    render("connection:c1", "/srv/app");
    await openMenu();
    await select("file-bookmarks-add");
    const { retry } = toastFailure.mock.calls[
      toastFailure.mock.calls.length - 1
    ][0] as ToastFailure;
    await act(async () => {
      retry?.();
    });
    expect(api.addFileBookmark).toHaveBeenCalledTimes(2);
    expect(api.addFileBookmark.mock.calls[1].slice(0, 2)).toEqual(["connection:c1", "/srv/app"]);
  });

  it("explains why bookmarks are unavailable without a scope", async () => {
    render(null);
    await openMenu();
    expect(q("file-bookmarks-unavailable")).not.toBeNull();
    expect(q("file-bookmarks-add")).toBeNull();
  });

  it("loads bookmarks from the backend on first use", async () => {
    useFileBookmarksStore.setState({ bookmarks: [], loaded: false });
    api.listFileBookmarks.mockResolvedValue([bookmark("x", "local", "/tmp")]);
    render("local");
    // The sub-menu mounts with its parent menu, so opening it is the first use.
    await openMenu();
    expect(api.listFileBookmarks).toHaveBeenCalled();
    for (let i = 0; i < 20 && !q("file-bookmark-item-x"); i++) await flush();
    expect(q("file-bookmark-item-x")).not.toBeNull();
  });

  describe("manage dialog", () => {
    async function openDialog(scope = "connection:c1") {
      const onNavigate = render(scope);
      await openMenu();
      await select("file-bookmarks-manage");
      expect(q("file-bookmarks-dialog")).not.toBeNull();
      return onNavigate;
    }

    /** Start renaming bookmark `id` with F2 on its focused row (#9688). */
    async function renameWithF2(id = "a") {
      pressOnRow(q(`file-bookmark-row-${id}`)!, "F2");
      await flush();
    }

    it("renames a bookmark inline with Enter", async () => {
      api.renameFileBookmark.mockResolvedValue(
        bookmark("a", "connection:c1", "/var/log", "System logs")
      );
      await openDialog();
      await renameWithF2();
      const input = q("file-bookmark-rename-input") as HTMLInputElement;
      expect(document.activeElement).toBe(input);
      typeInto(input, "System logs");
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      await flush();
      expect(api.renameFileBookmark).toHaveBeenCalledWith("a", "System logs");
      expect(q("file-bookmark-row-a")?.textContent).toContain("System logs");
    });

    it("cancels a rename with Escape without closing the dialog", async () => {
      await openDialog();
      await renameWithF2();
      const input = q("file-bookmark-rename-input") as HTMLInputElement;
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      await flush();
      expect(api.renameFileBookmark).not.toHaveBeenCalled();
      expect(q("file-bookmark-rename-input")).toBeNull();
      expect(q("file-bookmarks-dialog")).not.toBeNull();
    });

    // #9688: leaving the field keeps the typed name, as every rename does.
    it("keeps the typed name when the field loses focus", async () => {
      api.renameFileBookmark.mockResolvedValue(
        bookmark("a", "connection:c1", "/var/log", "System logs")
      );
      await openDialog();
      await renameWithF2();
      const input = q("file-bookmark-rename-input") as HTMLInputElement;
      typeInto(input, "System logs");
      await act(async () => {
        input.blur();
      });
      await flush();
      expect(api.renameFileBookmark).toHaveBeenCalledWith("a", "System logs");
      expect(q("file-bookmark-row-a")?.textContent).toContain("System logs");
      expect(q("file-bookmarks-dialog")).not.toBeNull();
    });

    it("saves nothing when the field loses focus with the name unchanged or empty", async () => {
      await openDialog();
      await renameWithF2();
      const input = q("file-bookmark-rename-input") as HTMLInputElement;
      typeInto(input, "   ");
      await act(async () => {
        input.blur();
      });
      await flush();
      expect(api.renameFileBookmark).not.toHaveBeenCalled();
      expect(q("file-bookmark-rename-input")).toBeNull();
      expect(q("file-bookmark-row-a")?.textContent).toContain("logs");
    });

    it("refuses a name another bookmark of the connection has", async () => {
      useFileBookmarksStore.setState({
        bookmarks: [
          bookmark("a", "connection:c1", "/var/log", "logs"),
          bookmark("c", "connection:c1", "/srv", "Server"),
        ],
        loaded: true,
      });
      await openDialog();
      await renameWithF2();
      const input = q("file-bookmark-rename-input") as HTMLInputElement;
      typeInto(input, "server");
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(api.renameFileBookmark).not.toHaveBeenCalled();
      expect(q("inline-rename-error")?.textContent).toBe(
        "A bookmark named “server” already exists."
      );
    });

    it("gives each row the shared row menu: Open, Rename, Remove", async () => {
      await openDialog();
      expect(expectOneRowMenu(q("file-bookmark-row-a")!)).toEqual([
        "OpenEnter",
        "RenameF2",
        "---",
        "RemoveDelete",
      ]);
    });

    it("renames from the row menu's Rename", async () => {
      api.renameFileBookmark.mockResolvedValue(
        bookmark("a", "connection:c1", "/var/log", "System logs")
      );
      await openDialog();
      rightClick(q("file-bookmark-row-a")!);
      chooseMenuItem("file-bookmark-menu-rename-a");
      await flush();
      const input = q("file-bookmark-rename-input") as HTMLInputElement;
      expect(input).not.toBeNull();
      typeInto(input, "System logs");
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      await flush();
      expect(api.renameFileBookmark).toHaveBeenCalledWith("a", "System logs");
    });

    it("removes a bookmark", async () => {
      api.removeFileBookmark.mockResolvedValue(undefined);
      await openDialog();
      await select("file-bookmark-remove-a");
      expect(api.removeFileBookmark).toHaveBeenCalledWith("a");
      expect(q("file-bookmark-row-a")).toBeNull();
    });

    it("shows a raw folder's path as text and still opens its address (#7867)", async () => {
      useFileBookmarksStore.setState({
        bookmarks: [bookmark("r", "connection:c1", RAW_DIR, RAW_DIR)],
        loaded: true,
      });
      const onNavigate = await openDialog();
      const row = q("file-bookmark-row-r");
      expect(row?.textContent).toContain(RAW_SHOWN);
      expect(row?.textContent).not.toContain("\u0000");
      expect(row?.querySelector("[title]")).toBeNull();
      await select("file-bookmark-open-r");
      expect(onNavigate).toHaveBeenCalledWith(RAW_DIR);
    });

    it("opens a bookmark and closes the dialog", async () => {
      const onNavigate = await openDialog();
      await select("file-bookmark-open-a");
      expect(onNavigate).toHaveBeenCalledWith("/var/log");
      expect(q("file-bookmarks-dialog")).toBeNull();
    });
  });
});

describe("bookmarkNameError (#9688)", () => {
  it("names a taken name without case and ignores the bookmark itself", () => {
    const list = [bookmark("a", "s", "/a", "Logs"), bookmark("b", "s", "/b", "Etc")];
    expect(bookmarkNameError(list, "b", "logs")).toBe("A bookmark named “logs” already exists.");
    expect(bookmarkNameError(list, "a", "LOGS")).toBeNull();
    expect(bookmarkNameError(list, "a", "Fresh")).toBeNull();
  });
});
