/**
 * Tests that the file-browser inline editors (New File, New Folder, and the
 * inline rename) compose from the shared `Input` primitive rather than the
 * retired bespoke `.file-browser__new-dir-input` skin (#1390).
 *
 * Covers: the New File / New Folder toolbar actions open an inline row on the
 * shared `InlineRenameInput` (#8803), the editors keep their Enter-commits /
 * Escape-cancels behavior, and rename, New file and New folder check a name
 * with the shared rules: `/`, `..` and a listed name are refused in the field,
 * and a failed create keeps the field on the typed name. A local folder on
 * Windows also refuses the names Windows can't hold (#8836).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { FileBrowser } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import { seedLayoutState } from "@/test/layoutState";
import { findFileBrowserAction } from "@/test/fileBrowserMenu";
import { setupVirtualListSizing } from "@/test/virtualListSize";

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
  { name: "docs", path: "/home/docs", isDirectory: true, size: 0, modified: "" },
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

async function click(testId: string) {
  // "New ▸ File / Folder" entries live in the "New ▾" menu (#5832).
  const el = (await findFileBrowserAction(testId)) as HTMLElement;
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

setupFileBrowsersRegion();
setupVirtualListSizing();

describe("FileBrowser — inline editors use the shared Input primitive (#1390)", () => {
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

  it("renders the New File editor via the shared Input primitive", async () => {
    await renderLocal();
    await click("file-browser-new-file");

    const input = container.querySelector(
      '[data-testid="file-browser-new-file-input"]'
    ) as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.classList.contains("ui-input")).toBe(true);
    expect(input.closest("[data-inline-rename]")).not.toBeNull();
    expect(input.closest(".file-list__new-entry")).not.toBeNull();
    expect(input.classList.contains("file-browser__new-dir-input")).toBe(false);
  });

  it("focuses the name field opened from 'New ▸ File / Folder' (#5832)", async () => {
    await renderLocal();
    for (const kind of ["file", "folder"]) {
      await click(`file-browser-new-${kind}`);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      const input = container.querySelector(`[data-testid="file-browser-new-${kind}-input"]`);
      expect(document.activeElement, kind).toBe(input);
      await act(async () => {
        input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
    }
  });

  it("renders the New Folder editor via the shared Input primitive", async () => {
    await renderLocal();
    await click("file-browser-new-folder");

    const input = container.querySelector(
      '[data-testid="file-browser-new-folder-input"]'
    ) as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.classList.contains("ui-input")).toBe(true);
    expect(input.closest("[data-inline-rename]")).not.toBeNull();
    expect(input.closest(".file-list__new-entry")).not.toBeNull();
    expect(input.classList.contains("file-browser__new-dir-input")).toBe(false);
  });

  it("commits a new file on Enter and dismisses the editor", async () => {
    await renderLocal();
    await click("file-browser-new-file");

    const input = container.querySelector(
      '[data-testid="file-browser-new-file-input"]'
    ) as HTMLInputElement;
    await act(async () => {
      typeInto(input, "notes.txt");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flushAsync();

    expect(mockedInvoke).toHaveBeenCalledWith("local_write_file", {
      path: "/home/notes.txt",
      content: "",
      exclusive: true,
    });
    expect(container.querySelector('[data-testid="file-browser-new-file-input"]')).toBeNull();
  });

  it("cancels the New Folder editor on Escape without creating anything", async () => {
    await renderLocal();
    await click("file-browser-new-folder");

    const input = container.querySelector(
      '[data-testid="file-browser-new-folder-input"]'
    ) as HTMLInputElement;
    await act(async () => {
      typeInto(input, "should-not-apply");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await flushAsync();

    expect(mockedInvoke).not.toHaveBeenCalledWith("local_mkdir", expect.anything());
    expect(container.querySelector('[data-testid="file-browser-new-folder-input"]')).toBeNull();
  });

  describe("name checks (#8803)", () => {
    const field = (kind: string) =>
      container.querySelector(`[data-testid="file-browser-new-${kind}-input"]`) as HTMLInputElement;
    const errorText = () =>
      container.querySelector('[data-testid="inline-rename-error"]')?.textContent ?? null;

    async function enter(input: HTMLInputElement, value: string) {
      await act(async () => {
        typeInto(input, value);
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      await flushAsync();
    }

    for (const kind of ["file", "folder"]) {
      it(`refuses / and .. for a new ${kind} in the field`, async () => {
        await renderLocal();
        await click(`file-browser-new-${kind}`);
        await enter(field(kind), "a/b");
        expect(errorText()).toBe("A name cannot contain / or \\.");
        await enter(field(kind), "..");
        expect(errorText()).toBe("“..” is not a valid name.");
        expect(field(kind).value).toBe("..");
        expect(mockedInvoke).not.toHaveBeenCalledWith("local_mkdir", expect.anything());
        expect(mockedInvoke).not.toHaveBeenCalledWith("local_write_file", expect.anything());
      });
    }

    it("refuses a new folder whose name already exists, before creating it", async () => {
      await renderLocal();
      await click("file-browser-new-folder");
      await enter(field("folder"), "docs");
      expect(errorText()).toBe("“docs” already exists here.");
      expect(mockedInvoke).not.toHaveBeenCalledWith("local_mkdir", expect.anything());
      await enter(field("folder"), "fresh");
      expect(mockedInvoke).toHaveBeenCalledWith("local_mkdir", { path: "/home/fresh" });
      expect(field("folder")).toBeNull();
    });

    it("keeps the field on the typed name when the folder cannot be made", async () => {
      mockedInvoke.mockImplementation((cmd: string) => {
        if (cmd === "local_list_dir") return Promise.resolve(entries);
        if (cmd === "local_mkdir") return Promise.reject(new Error("permission denied"));
        return Promise.resolve(undefined);
      });
      await renderLocal();
      await click("file-browser-new-folder");
      await enter(field("folder"), "locked");
      expect(field("folder").value).toBe("locked");
      expect(errorText()).toContain("locked");
    });

    it("refuses names Windows can't hold in a local folder on Windows (#8836)", async () => {
      const agent = vi.spyOn(window.navigator, "userAgent", "get");
      agent.mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
      try {
        await renderLocal();
        await click("file-browser-new-folder");
        await enter(field("folder"), "nul.txt");
        expect(errorText()).toBe("“nul.txt” is reserved by Windows. Choose another name.");
        await enter(field("folder"), "a?b");
        expect(errorText()).toBe('A name on Windows cannot contain < > : " | ? or *.');
        await enter(field("folder"), "notes.");
        expect(errorText()).toBe("A name on Windows cannot end with a dot or a space.");
        expect(mockedInvoke).not.toHaveBeenCalledWith("local_mkdir", expect.anything());
      } finally {
        agent.mockRestore();
      }
    });

    it("keeps the POSIX rules for a local folder off Windows (#8836)", async () => {
      await renderLocal();
      await click("file-browser-new-folder");
      await enter(field("folder"), "CON");
      expect(mockedInvoke).toHaveBeenCalledWith("local_mkdir", { path: "/home/CON" });
    });

    it("refuses / and a clash on rename in the field", async () => {
      await renderLocal();
      const row = container.querySelector('[data-testid="file-row-report.pdf"]') as HTMLElement;
      await act(async () => {
        row.click();
      });
      await act(async () => {
        container
          .querySelector('[data-testid="file-browser-list"]')!
          .dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
      });
      await flushAsync();
      const input = container.querySelector(
        '[data-testid="file-row-rename-input"]'
      ) as HTMLInputElement;
      await enter(input, "x/y.pdf");
      expect(errorText()).toBe("A name cannot contain / or \\.");
      await enter(input, "docs");
      expect(errorText()).toBe("“docs” already exists here.");
      expect(mockedInvoke).not.toHaveBeenCalledWith("local_rename", expect.anything());
    });
  });
});
