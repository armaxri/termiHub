/**
 * Rename, New File and OS drop never replace an existing entry without asking
 * (#5157): each goes through the same exists-check and "{Verb} and replace?"
 * dialog as move/paste, and an upload also offers Keep both / Skip. A rename
 * or New File to a name the folder lists is refused in the field (#8803, the
 * one clash rule); the prompt covers a name the listing did not show yet.
 * Driven through the real FileBrowser on the local pane with the Tauri IPC
 * mocked.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { FileBrowser } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import { seedLayoutState } from "@/test/layoutState";
import { findFileBrowserAction } from "@/test/fileBrowserMenu";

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

vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return { ...actual, getHomeDir: vi.fn(() => Promise.resolve("/home/test")) };
});

const mockedInvoke = vi.mocked(invoke);

let container: HTMLDivElement;
let root: Root;

const entries = [
  { name: "report.pdf", path: "/home/report.pdf", isDirectory: false, size: 10, modified: "" },
  { name: "notes.txt", path: "/home/notes.txt", isDirectory: false, size: 4, modified: "" },
];
// A file that appears after the browser listed the folder (another program
// made it): the field cannot know it, the write's exists-check does.
const late = {
  name: "late.txt",
  path: "/home/late.txt",
  isDirectory: false,
  size: 1,
  modified: "",
};
let listing = entries;

function setActiveTab() {
  const tab: TerminalTab = {
    id: "tab-1",
    sessionId: "sess-1",
    title: "Test Tab",
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "panel-1",
    isActive: true,
  };
  const panel: LeafPanel = { type: "leaf", id: tab.panelId, tabs: [tab], activeTabId: tab.id };
  seedLayoutState({ activePanelId: tab.panelId, rootPanel: panel });
}

async function renderLocal() {
  setActiveTab();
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

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
  await flushAsync();
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function submit(input: HTMLInputElement, value: string) {
  await act(async () => {
    typeInto(input, value);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await flushAsync();
}

async function renameReportTo(newName: string) {
  await click(byTestId("file-row-report.pdf"));
  const list = byTestId("file-browser-list");
  await act(async () => {
    list.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
  });
  await flushAsync();
  await submit(byTestId("file-row-rename-input") as HTMLInputElement, newName);
}

async function createFile(name: string) {
  await click((await findFileBrowserAction("file-browser-new-file"))!);
  await submit(byTestId("file-browser-new-file-input") as HTMLInputElement, name);
}

async function osDrop(paths: string[]) {
  expect(dragDropHandler).not.toBeNull();
  await act(async () => {
    dragDropHandler!({ payload: { type: "drop", paths, position: { x: 0, y: 0 } } });
  });
  await flushAsync();
}

const dialog = () => byTestId("file-move-conflict-dialog");
const callsTo = (cmd: string) => mockedInvoke.mock.calls.filter(([c]) => c === cmd);

setupFileBrowsersRegion();
setupVirtualListSizing();

describe("FileBrowser — confirm before replacing an existing entry (#5157)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    dragDropHandler = null;
    useAppStore.setState(useAppStore.getInitialState());
    listing = entries;
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === "local_list_dir") return Promise.resolve(listing);
      if (cmd === "local_stat") return Promise.reject(new Error("not found"));
      return Promise.resolve(null);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  describe("rename", () => {
    it("renames at once (no-clobber) when the name is free", async () => {
      await renderLocal();
      await renameReportTo("fresh.pdf");
      expect(dialog()).toBeNull();
      expect(mockedInvoke).toHaveBeenCalledWith("local_rename", {
        oldPath: "/home/report.pdf",
        newPath: "/home/fresh.pdf",
        overwrite: false,
      });
    });

    it("refuses a listed name in the field, with no prompt (#8803)", async () => {
      await renderLocal();
      await renameReportTo("notes.txt");
      expect(callsTo("local_rename")).toHaveLength(0);
      expect(dialog()).toBeNull();
      expect(byTestId("inline-rename-error").textContent).toBe("“notes.txt” already exists here.");
      expect((byTestId("file-row-rename-input") as HTMLInputElement).value).toBe("notes.txt");
    });

    it("asks 'Rename and replace?' for a name added since the listing", async () => {
      await renderLocal();
      listing = [...entries, late];
      await renameReportTo("late.txt");
      expect(callsTo("local_rename")).toHaveLength(0);
      expect(dialog().textContent).toContain("Rename and replace?");
      expect(dialog().textContent).toContain("“late.txt” already exists in “home”");
      // Rename offers no Keep both.
      expect(byTestId("file-move-conflict-alternate")).toBeNull();
      await click(byTestId("file-move-conflict-confirm"));
      expect(mockedInvoke).toHaveBeenCalledWith("local_rename", {
        oldPath: "/home/report.pdf",
        newPath: "/home/late.txt",
        overwrite: true,
      });
    });

    it("renames nothing when the prompt is cancelled", async () => {
      await renderLocal();
      listing = [...entries, late];
      await renameReportTo("late.txt");
      await click(byTestId("file-move-conflict-cancel"));
      expect(callsTo("local_rename")).toHaveLength(0);
      expect(dialog()).toBeNull();
    });
  });

  describe("New File", () => {
    it("creates exclusively, without a prompt, when the name is free", async () => {
      await renderLocal();
      await createFile("todo.txt");
      expect(dialog()).toBeNull();
      expect(mockedInvoke).toHaveBeenCalledWith("local_write_file", {
        path: "/home/todo.txt",
        content: "",
        exclusive: true,
      });
    });

    it("refuses a listed name in the field, with no prompt (#8803)", async () => {
      await renderLocal();
      await createFile("notes.txt");
      expect(callsTo("local_write_file")).toHaveLength(0);
      expect(dialog()).toBeNull();
      expect(byTestId("inline-rename-error").textContent).toBe("“notes.txt” already exists here.");
    });

    it("asks 'Create and replace?' for a name added since the listing", async () => {
      await renderLocal();
      listing = [...entries, late];
      await createFile("late.txt");
      expect(callsTo("local_write_file")).toHaveLength(0);
      expect(dialog().textContent).toContain("Create and replace?");
      await click(byTestId("file-move-conflict-confirm"));
      expect(mockedInvoke).toHaveBeenCalledWith("local_write_file", {
        path: "/home/late.txt",
        content: "",
        exclusive: false,
      });
    });

    it("writes nothing when the prompt is cancelled", async () => {
      await renderLocal();
      listing = [...entries, late];
      await createFile("late.txt");
      await click(byTestId("file-move-conflict-cancel"));
      expect(callsTo("local_write_file")).toHaveLength(0);
    });
  });

  describe("OS drop (upload)", () => {
    it("copies at once when the name is free", async () => {
      await renderLocal();
      await osDrop(["/tmp/new.txt"]);
      expect(dialog()).toBeNull();
      expect(mockedInvoke).toHaveBeenCalledWith(
        "local_copy_start",
        expect.objectContaining({
          srcPath: "/tmp/new.txt",
          destPath: "/home/new.txt",
          overwrite: false,
        })
      );
    });

    it("offers Replace / Keep both / Skip for an existing name", async () => {
      await renderLocal();
      await osDrop(["/tmp/notes.txt"]);
      expect(callsTo("local_copy_start")).toHaveLength(0);
      expect(dialog().textContent).toContain("Upload and replace?");
      expect(byTestId("file-move-conflict-cancel").textContent).toBe("Skip");
      expect(byTestId("file-move-conflict-alternate").textContent).toBe("Keep both");
    });

    it("Replace copies over the existing name", async () => {
      await renderLocal();
      await osDrop(["/tmp/notes.txt"]);
      await click(byTestId("file-move-conflict-confirm"));
      expect(mockedInvoke).toHaveBeenCalledWith(
        "local_copy_start",
        // Only the confirmed Replace writes over the file (#7743).
        expect.objectContaining({
          srcPath: "/tmp/notes.txt",
          destPath: "/home/notes.txt",
          overwrite: true,
        })
      );
    });

    it("Keep both copies under a free name", async () => {
      await renderLocal();
      await osDrop(["/tmp/notes.txt"]);
      await click(byTestId("file-move-conflict-alternate"));
      expect(mockedInvoke).toHaveBeenCalledWith(
        "local_copy_start",
        expect.objectContaining({
          srcPath: "/tmp/notes.txt",
          destPath: "/home/notes (1).txt",
          overwrite: false,
        })
      );
    });

    it("Skip copies nothing, then the next dropped file still lands", async () => {
      await renderLocal();
      await osDrop(["/tmp/notes.txt", "/tmp/other.txt"]);
      // One prompt at a time: the second file waits for the first decision.
      expect(callsTo("local_copy_start")).toHaveLength(0);
      await click(byTestId("file-move-conflict-skip"));
      await flushAsync();
      const copies = callsTo("local_copy_start");
      expect(copies).toHaveLength(1);
      expect(copies[0][1]).toMatchObject({
        srcPath: "/tmp/other.txt",
        destPath: "/home/other.txt",
      });
    });
  });

  describe("multi-file drop with name conflicts (#6521)", () => {
    const threeFiles = ["/tmp/report.pdf", "/tmp/notes.txt", "/tmp/new.txt"];
    const copiedTo = () =>
      callsTo("local_copy_start").map(([, args]) => (args as { destPath: string }).destPath);

    it("asks one question for both existing names and copies nothing yet", async () => {
      await renderLocal();
      await osDrop(threeFiles);
      expect(copiedTo()).toEqual([]);
      expect(dialog().textContent).toContain("Some items already exist");
      expect(dialog().textContent).toContain(
        "2 of 3 items already exist in “home”: “report.pdf”, “notes.txt”."
      );
      expect(byTestId("file-move-conflict-cancel").textContent).toBe("Cancel upload");
      // The listing is read once for the whole batch.
      expect(callsTo("local_list_dir").length).toBeGreaterThan(0);
    });

    it("Skip them (the default) copies only the new file, with no further prompt", async () => {
      await renderLocal();
      await osDrop(threeFiles);
      await click(byTestId("file-move-conflict-confirm"));
      await flushAsync();
      expect(dialog()).toBeNull();
      expect(copiedTo()).toEqual(["/home/new.txt"]);
    });

    it("Replace them copies all three over the existing names", async () => {
      await renderLocal();
      await osDrop(threeFiles);
      await click(byTestId("file-batch-conflict-replace"));
      expect(byTestId("file-move-conflict-confirm").textContent).toBe("Upload and replace");
      await click(byTestId("file-move-conflict-confirm"));
      await flushAsync();
      expect(dialog()).toBeNull();
      expect(copiedTo()).toEqual(["/home/report.pdf", "/home/notes.txt", "/home/new.txt"]);
    });

    it("Keep both copies the existing names under free names", async () => {
      await renderLocal();
      await osDrop(threeFiles);
      await click(byTestId("file-batch-conflict-keep-both"));
      await click(byTestId("file-move-conflict-confirm"));
      await flushAsync();
      expect(dialog()).toBeNull();
      expect(copiedTo()).toEqual(["/home/report (1).pdf", "/home/notes (1).txt", "/home/new.txt"]);
    });

    it("Cancel upload copies nothing", async () => {
      await renderLocal();
      await osDrop(threeFiles);
      await click(byTestId("file-move-conflict-cancel"));
      await flushAsync();
      expect(dialog()).toBeNull();
      expect(copiedTo()).toEqual([]);
    });

    it("Choose for each item asks per file with its position; Cancel stops the rest", async () => {
      await renderLocal();
      await osDrop(threeFiles);
      await click(byTestId("file-batch-conflict-per-item"));
      await click(byTestId("file-move-conflict-confirm"));
      expect(dialog().textContent).toContain("Conflict 1 of 2. “report.pdf” already exists");
      await click(byTestId("file-move-conflict-skip"));
      expect(dialog().textContent).toContain("Conflict 2 of 2. “notes.txt” already exists");
      // The last conflict has no "rest" to apply the choice to.
      expect(byTestId("file-move-conflict-apply-to-rest")).toBeNull();
      await click(byTestId("file-move-conflict-cancel"));
      await flushAsync();
      expect(dialog()).toBeNull();
      // new.txt came after the cancelled file, so it was not copied either.
      expect(copiedTo()).toEqual([]);
    });

    it("'Do the same for the rest' answers the remaining conflicts", async () => {
      await renderLocal();
      await osDrop(threeFiles);
      await click(byTestId("file-batch-conflict-per-item"));
      await click(byTestId("file-move-conflict-confirm"));
      await click(byTestId("file-move-conflict-apply-to-rest"));
      await click(byTestId("file-move-conflict-confirm"));
      await flushAsync();
      expect(dialog()).toBeNull();
      expect(copiedTo()).toEqual(["/home/report.pdf", "/home/notes.txt", "/home/new.txt"]);
    });

    it("labels the confirm Continue when Choose for each item is picked", async () => {
      await renderLocal();
      await osDrop(threeFiles);
      expect(byTestId("file-move-conflict-confirm").textContent).toBe("Upload");
      await click(byTestId("file-batch-conflict-per-item"));
      expect(byTestId("file-move-conflict-confirm").textContent).toBe("Continue");
    });

    // #6542: ticking the opt-out leaves focus on it; Enter there must not run
    // "Upload and replace" for every remaining file.
    it("Enter on 'Do the same for the rest' replaces nothing and keeps the prompt open", async () => {
      await renderLocal();
      await osDrop(threeFiles);
      await click(byTestId("file-batch-conflict-per-item"));
      await click(byTestId("file-move-conflict-confirm"));
      const box = byTestId("file-move-conflict-apply-to-rest");
      await click(box);
      expect(box.getAttribute("aria-checked")).toBe("true");
      await act(async () => {
        box.focus();
        box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      await flushAsync();
      expect(dialog().textContent).toContain("Conflict 1 of 2. “report.pdf” already exists");
      expect(copiedTo()).toEqual([]);
      // Enter from the dialog body does not bulk-replace either while ticked.
      await act(async () => {
        dialog().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      await flushAsync();
      expect(dialog()).not.toBeNull();
      expect(copiedTo()).toEqual([]);
    });

    it("asks once, not per file, when the folder cannot be listed", async () => {
      await renderLocal();
      // The folder showed, but the batch's exists-check cannot list it.
      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === "local_list_dir") return Promise.reject(new Error("permission denied"));
        if (cmd === "local_stat") return Promise.reject(new Error("not found"));
        return Promise.resolve(null);
      });
      await osDrop(threeFiles);
      expect(dialog().textContent).toContain("Could not check “home” for existing items");
      expect(dialog().textContent).toContain("Upload all 3 items anyway?");
      await click(byTestId("file-move-conflict-confirm"));
      await flushAsync();
      expect(dialog()).toBeNull();
      expect(copiedTo()).toEqual(["/home/report.pdf", "/home/notes.txt", "/home/new.txt"]);
    });
  });
});
