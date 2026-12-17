/**
 * Tests for inline file rename after replacing the native `window.prompt`
 * with an in-row editable input (#1348).
 *
 * Covers: F2 and the context-menu Rename action both start an inline edit;
 * the base name is pre-selected with the extension preserved; Enter commits
 * the rename via the backend; Escape cancels; and no native prompt is used.
 * Also (#4637): focus returns to the renamed row when the edit ends, and the
 * editor's keys never drive the listbox's navigation, type-ahead or activation.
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

const mockedInvoke = vi.mocked(invoke);

let container: HTMLDivElement;
let root: Root;

const entries = [
  { name: "report.pdf", path: "/home/report.pdf", isDirectory: false, size: 10, modified: "" },
  { name: "mydir", path: "/home/mydir", isDirectory: true, size: 0, modified: "" },
];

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

/** Focus the report.pdf file row (setting it active) then press F2 on the list. */
async function startRenameOnReport() {
  const fileRow = container.querySelector('[data-testid="file-row-report.pdf"]') as HTMLElement;
  await act(async () => {
    fileRow.click();
  });
  const list = container.querySelector('[data-testid="file-browser-list"]') as HTMLElement;
  await act(async () => {
    list.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
  });
  await flushAsync();
}

setupFileBrowsersRegion();
// Size the virtualized list so its rows mount under jsdom.
setupVirtualListSizing();

describe("FileBrowser — inline rename (#1348)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === "local_list_dir") return Promise.resolve(entries);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("starts an inline edit on F2 with the base name pre-selected", async () => {
    const promptSpy = vi.spyOn(window, "prompt");
    await renderLocal();

    await startRenameOnReport();

    const input = container.querySelector(
      '[data-testid="file-row-rename-input"]'
    ) as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.value).toBe("report.pdf");
    // Base name selected, extension preserved.
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("report".length);
    expect(promptSpy).not.toHaveBeenCalled();
    promptSpy.mockRestore();
  });

  it("renders the rename editor via the shared Input primitive", async () => {
    await renderLocal();

    await startRenameOnReport();

    const input = container.querySelector(
      '[data-testid="file-row-rename-input"]'
    ) as HTMLInputElement;
    expect(input).toBeTruthy();
    // The one inline rename field (#7908, #7911), composed from the shared
    // Input primitive, not the retired bespoke `.file-browser__new-dir-input` skin.
    expect(input.classList.contains("ui-input")).toBe(true);
    expect(input.classList.contains("ui-inline-rename__input")).toBe(true);
    expect(input.classList.contains("file-browser__new-dir-input")).toBe(false);
  });

  it("commits the rename via the backend on Enter", async () => {
    await renderLocal();

    await startRenameOnReport();

    const input = container.querySelector(
      '[data-testid="file-row-rename-input"]'
    ) as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      )!.set!;
      setter.call(input, "renamed.pdf");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flushAsync();

    expect(mockedInvoke).toHaveBeenCalledWith("local_rename", {
      oldPath: "/home/report.pdf",
      newPath: "/home/renamed.pdf",
      overwrite: false,
    });
    // Input dismissed after commit.
    expect(container.querySelector('[data-testid="file-row-rename-input"]')).toBeNull();
  });

  it("cancels the rename on Escape without calling the backend", async () => {
    await renderLocal();

    await startRenameOnReport();

    const input = container.querySelector(
      '[data-testid="file-row-rename-input"]'
    ) as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      )!.set!;
      setter.call(input, "should-not-apply.pdf");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await flushAsync();

    expect(mockedInvoke).not.toHaveBeenCalledWith("local_rename", expect.anything());
    expect(container.querySelector('[data-testid="file-row-rename-input"]')).toBeNull();
  });

  it("does not commit a rename when the name is unchanged", async () => {
    await renderLocal();

    await startRenameOnReport();

    const input = container.querySelector(
      '[data-testid="file-row-rename-input"]'
    ) as HTMLInputElement;
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flushAsync();

    expect(mockedInvoke).not.toHaveBeenCalledWith("local_rename", expect.anything());
  });

  function renameInput(): HTMLInputElement {
    return container.querySelector('[data-testid="file-row-rename-input"]') as HTMLInputElement;
  }

  function setInputValue(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  it("focuses the rename input when the edit starts", async () => {
    await renderLocal();
    await startRenameOnReport();
    expect(document.activeElement).toBe(renameInput());
  });

  it("returns focus to the row after committing with Enter", async () => {
    await renderLocal();
    await startRenameOnReport();
    const input = renameInput();
    await act(async () => {
      setInputValue(input, "renamed.pdf");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flushAsync();

    expect(mockedInvoke).toHaveBeenCalledWith("local_rename", {
      oldPath: "/home/report.pdf",
      newPath: "/home/renamed.pdf",
      overwrite: false,
    });
    expect(document.activeElement).toBe(
      container.querySelector('[data-testid="file-row-report.pdf"]')
    );
  });

  it("returns focus to the row after cancelling with Escape", async () => {
    await renderLocal();
    await startRenameOnReport();
    const input = renameInput();
    await act(async () => {
      setInputValue(input, "nope.pdf");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await flushAsync();

    expect(mockedInvoke).not.toHaveBeenCalledWith("local_rename", expect.anything());
    const row = container.querySelector('[data-testid="file-row-report.pdf"]') as HTMLElement;
    expect(document.activeElement).toBe(row);
    // The row is back as an option of the listbox, still the roving Tab stop.
    expect(row.getAttribute("role")).toBe("option");
    expect(row.getAttribute("tabindex")).toBe("0");
  });

  it("keeps typed keys inside the editor instead of driving list type-ahead", async () => {
    await renderLocal();
    await startRenameOnReport();
    const input = renameInput();
    // "m" would type-ahead to the "mydir" row if the key reached the list.
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    await flushAsync();
    expect(renameInput()).toBe(input);
    expect(document.activeElement).toBe(input);
  });

  it("does not navigate into or open the entry when Enter commits", async () => {
    await renderLocal();
    // Rename the folder: an Enter that leaked to the list would navigate into it.
    const dirRow = container.querySelector('[data-testid="file-row-mydir"]') as HTMLElement;
    await act(async () => {
      dirRow.click();
    });
    const list = container.querySelector('[data-testid="file-browser-list"]') as HTMLElement;
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
    });
    await flushAsync();
    mockedInvoke.mockClear();

    const input = renameInput();
    await act(async () => {
      setInputValue(input, "otherdir");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flushAsync();

    expect(mockedInvoke).toHaveBeenCalledWith("local_rename", {
      oldPath: "/home/mydir",
      newPath: "/home/otherdir",
      overwrite: false,
    });
    expect(mockedInvoke).not.toHaveBeenCalledWith("local_list_dir", { path: "/home/mydir" });
  });
  /**
   * A name that is not valid UTF-8 (#7868): the editor suggests a valid
   * name, and the shown name, which is not its real name, never closes the
   * editor silently.
   */
  describe("a name that is not valid UTF-8 (#7868)", () => {
    /** `/home/caf\xe9.txt`, as a local listing sends it (#7824). */
    const RAW = "L2hvbWUvY2Fm6S50eHQ";
    const rawEntry = {
      name: "caf\uFFFD.txt",
      path: "/home/caf\uFFFD.txt",
      rawPath: RAW,
      undecodableName: true,
      isDirectory: false,
      size: 1,
      modified: "",
    };

    async function startRenameOnRaw() {
      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === "local_list_dir") return Promise.resolve([...entries, rawEntry]);
        return Promise.resolve(undefined);
      });
      await renderLocal();
      const row = container.querySelector('[data-testid="file-row-caf\uFFFD.txt"]') as HTMLElement;
      await act(async () => {
        row.click();
      });
      const list = container.querySelector('[data-testid="file-browser-list"]') as HTMLElement;
      await act(async () => {
        list.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
      });
      await flushAsync();
    }

    const hint = () => container.querySelector('[data-testid="file-row-rename-hint"]');

    it("suggests a valid name with the replaced characters selected, and says why", async () => {
      await startRenameOnRaw();
      const input = renameInput();
      expect(input.value).toBe("caf_.txt");
      expect(input.selectionStart).toBe(3);
      expect(input.selectionEnd).toBe(4);
      expect(hint()?.textContent).toContain("not valid text (UTF-8)");
      expect(input.getAttribute("aria-describedby")).toBe(hint()?.id);
    });

    it("renames by the raw address when the suggestion is accepted", async () => {
      await startRenameOnRaw();
      await act(async () => {
        renameInput().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      await flushAsync();
      expect(mockedInvoke).toHaveBeenCalledWith(
        "local_rename",
        expect.objectContaining({ newPath: "/home/caf_.txt" })
      );
    });

    it("keeps the editor open and explains when the shown name is submitted", async () => {
      await startRenameOnRaw();
      const input = renameInput();
      await act(async () => {
        setInputValue(input, "caf\uFFFD.txt");
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      await flushAsync();
      expect(mockedInvoke).not.toHaveBeenCalledWith("local_rename", expect.anything());
      expect(renameInput()).toBe(input);
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(hint()?.textContent).toContain("only how the name is shown");
    });

    it("shows no hint for a name that is valid text", async () => {
      await renderLocal();
      await startRenameOnReport();
      expect(hint()).toBeNull();
      expect(renameInput().getAttribute("aria-describedby")).toBeNull();
    });
  });
});
