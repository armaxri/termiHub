/**
 * TransferPane's reset effect (#4370): a new directory clears the selection,
 * and an unrelated re-render (new entries, a new selection) does not. Plus its
 * path bar (#5541): the sidebar's folding breadcrumbs with an edit mode.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { tooltipOf } from "@/test/tooltip";
import { act, StrictMode } from "react";
import { createRoot, Root } from "react-dom/client";
import { DndContext } from "@dnd-kit/core";
import type { FileEntry } from "@/types/connection";

vi.mock("@/components/Sidebar/FileBookmarksMenu", () => ({
  FileBookmarksSubmenu: () => null,
  FileBookmarksManageDialog: () => null,
}));

import { TooltipProvider } from "@/components/ui";
import { setupVirtualListSizing } from "@/test/virtualListSize";

// The pane rows are virtualized (#6643): give the list a viewport under jsdom.
setupVirtualListSizing({
  listClass: "transfer-pane__list",
  innerClass: "transfer-pane__list-inner",
  height: 600,
});
import { TransferPane } from "./TransferPane";
import type { PaneListing } from "./usePaneListing";

function entry(name: string): FileEntry {
  return {
    name,
    path: `/home/${name}`,
    isDirectory: false,
    size: 1,
    modified: "",
    permissions: null,
  } as FileEntry;
}

function listing(path: string, entries: FileEntry[] = [entry("a"), entry("b")]): PaneListing {
  return {
    path,
    entries,
    loading: false,
    error: null,
    navigate: vi.fn(() => Promise.resolve()),
    refresh: vi.fn(() => Promise.resolve()),
    retry: vi.fn(() => Promise.resolve()),
    dismissError: vi.fn(),
    up: vi.fn(() => Promise.resolve()),
    backTarget: null,
    forwardTarget: null,
    back: vi.fn(() => Promise.resolve()),
    forward: vi.fn(() => Promise.resolve()),
    ops: {
      list: vi.fn(() => Promise.resolve([])),
      mkdir: vi.fn(() => Promise.resolve()),
      rename: vi.fn(() => Promise.resolve()),
      remove: vi.fn(() => Promise.resolve()),
    },
  };
}

let container: HTMLDivElement;
let root: Root;

function render(
  paneListing: PaneListing,
  onSelectionChange: (next: ReadonlySet<string>) => void,
  placeholder?: string
) {
  act(() => {
    root.render(
      <TooltipProvider>
        <DndContext>
          <TransferPane
            side="local"
            title="Local"
            listing={paneListing}
            onSelectionChange={onSelectionChange}
            onCopy={vi.fn()}
            otherTitle="Other"
            onOpenFile={vi.fn()}
            copyBlocker={{ kind: "none" }}
            bookmarkScope={null}
            placeholder={placeholder}
          />
        </DndContext>
      </TooltipProvider>
    );
  });
}

describe("TransferPane reset effect (#4370)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  /** The selection the pane last reported. */
  const lastReported = (spy: ReturnType<typeof vi.fn>) =>
    [...(spy.mock.calls[spy.mock.calls.length - 1]?.[0] as ReadonlySet<string>)].sort();

  function clickRow(name: string, init: MouseEventInit = {}) {
    act(() => {
      q(`transfer-pane-local-row-${name}`)!.dispatchEvent(
        new MouseEvent("click", { bubbles: true, ...init })
      );
    });
  }

  it("clears the selection when the directory changes", () => {
    const onSelectionChange = vi.fn();
    render(listing("/home"), onSelectionChange);
    clickRow("a");
    expect(lastReported(onSelectionChange)).toEqual(["/home/a"]);

    render(listing("/home/sub"), onSelectionChange);

    expect(lastReported(onSelectionChange)).toEqual([]);
  });

  it("keeps the selection across a re-render in the same directory", () => {
    const onSelectionChange = vi.fn();
    render(listing("/home"), onSelectionChange);
    clickRow("a");
    clickRow("b", { shiftKey: true });

    render(listing("/home", [entry("a"), entry("b"), entry("c")]), onSelectionChange);
    render(listing("/home"), onSelectionChange);

    expect(lastReported(onSelectionChange)).toEqual(["/home/a", "/home/b"]);
  });

  it("keeps a seeded selection under StrictMode's double effect run (#8011)", () => {
    const onSelectionChange = vi.fn();
    act(() => {
      root.render(
        <StrictMode>
          <TooltipProvider>
            <DndContext>
              <TransferPane
                side="local"
                title="Local"
                listing={listing("/home")}
                initialSelected={["/home/b"]}
                onSelectionChange={onSelectionChange}
                onCopy={vi.fn()}
                otherTitle="Other"
                onOpenFile={vi.fn()}
                copyBlocker={{ kind: "none" }}
                bookmarkScope={null}
              />
            </DndContext>
          </TooltipProvider>
        </StrictMode>
      );
    });

    expect(lastReported(onSelectionChange)).toEqual(["/home/b"]);
    expect(q("transfer-pane-local-row-b")?.getAttribute("aria-selected")).toBe("true");
  });

  it("syncs the path bar to the new directory", () => {
    const onSelectedChange = vi.fn();
    render(listing("/home"), onSelectedChange);
    render(listing("/var/log"), onSelectedChange);

    expect(tooltipOf(q("transfer-pane-local-path-copy"))).toBe("Copy path\n/var/log");
  });

  it("shows the local pane's Windows path with native backslashes (#7186)", () => {
    const ua = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    try {
      render(listing("C:/Users/me"), vi.fn());
      expect(tooltipOf(q("transfer-pane-local-path-copy"))).toBe("Copy path\nC:\\Users\\me");
    } finally {
      ua.mockRestore();
    }
  });
});

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function keyDown(el: Element, init: KeyboardEventInit) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
  });
}

describe("TransferPane path bar (#5541)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows the path as breadcrumbs with the full path as the tooltip", () => {
    render(listing("/srv/app/releases"), vi.fn());
    const nav = q("transfer-pane-local-current-path");
    // "Copy path" names the full path; the bar has no native title (#9874).
    expect(nav?.hasAttribute("title")).toBe(false);
    expect(tooltipOf(q("transfer-pane-local-path-copy"))).toBe("Copy path\n/srv/app/releases");
    expect(nav?.getAttribute("aria-label")).toBe("Local path");
    const crumbs = Array.from(nav!.querySelectorAll("button")).map((b) => b.dataset.testid);
    expect(crumbs).toEqual([
      "transfer-pane-local-crumb-/",
      "transfer-pane-local-crumb-srv",
      "transfer-pane-local-crumb-app",
      "transfer-pane-local-crumb-releases",
    ]);
    // No plain text field until the user asks to edit.
    expect(q("transfer-pane-local-path-input")).toBeNull();
  });

  it("navigates the pane when an ancestor segment is clicked", () => {
    const paneListing = listing("/srv/app/releases");
    render(paneListing, vi.fn());
    act(() => q("transfer-pane-local-crumb-app")?.click());
    expect(paneListing.navigate).toHaveBeenCalledWith("/srv/app");
  });

  it("edits the full path from the current folder and navigates on Enter", () => {
    const paneListing = listing("/srv/app");
    render(paneListing, vi.fn());
    act(() => q("transfer-pane-local-crumb-app")?.click());
    const input = q("transfer-pane-local-path-input") as HTMLInputElement;
    expect(input.value).toBe("/srv/app");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, "/var/log");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    keyDown(input, { key: "Enter" });
    expect(paneListing.navigate).toHaveBeenCalledWith("/var/log");
    expect(q("transfer-pane-local-path-input")).toBeNull();
  });

  it("opens the path editor on Ctrl+L from the focused list (Windows/Linux)", () => {
    render(listing("/srv/app"), vi.fn());
    keyDown(q("transfer-pane-local-list")!, { key: "l", code: "KeyL", ctrlKey: true });
    expect((q("transfer-pane-local-path-input") as HTMLInputElement).value).toBe("/srv/app");
  });

  it("offers no editor while the pane has nothing to list", () => {
    render(listing(""), vi.fn(), "Pick a remote session");
    expect(q("transfer-pane-local-path-edit")).toBeNull();
    keyDown(q("transfer-pane-local")!, { key: "l", code: "KeyL", ctrlKey: true });
    expect(q("transfer-pane-local-path-input")).toBeNull();
  });
});

describe("TransferPane back / forward (#7101)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function withHistory(back: string | null, forward: string | null): PaneListing {
    return { ...listing("/var/log"), backTarget: back, forwardTarget: forward };
  }

  it("puts Back and Forward before Up, naming their folders", () => {
    render(withHistory("/srv/app/config", null), vi.fn());
    const toolbar = q("transfer-pane-local-up")!.parentElement!;
    const ids = Array.from(toolbar.querySelectorAll("button")).map((b) => b.dataset.testid);
    expect(ids.slice(0, 3)).toEqual([
      "transfer-pane-local-back",
      "transfer-pane-local-forward",
      "transfer-pane-local-up",
    ]);
    expect(q("transfer-pane-local-back")?.getAttribute("aria-label")).toBe("Local: Back to config");
    expect((q("transfer-pane-local-forward") as HTMLButtonElement).disabled).toBe(true);
  });

  it("steps back and forward from the buttons", () => {
    const paneListing = withHistory("/srv", "/etc");
    render(paneListing, vi.fn());
    act(() => q("transfer-pane-local-back")?.click());
    act(() => q("transfer-pane-local-forward")?.click());
    expect(paneListing.back).toHaveBeenCalledTimes(1);
    expect(paneListing.forward).toHaveBeenCalledTimes(1);
  });

  it("steps with Alt+Left / Alt+Right from the focused list", () => {
    const paneListing = withHistory("/srv", "/etc");
    render(paneListing, vi.fn());
    const list = q("transfer-pane-local-list")!;
    keyDown(list, { key: "ArrowLeft", code: "ArrowLeft", altKey: true });
    expect(paneListing.back).toHaveBeenCalledTimes(1);
    keyDown(list, { key: "ArrowRight", code: "ArrowRight", altKey: true });
    expect(paneListing.forward).toHaveBeenCalledTimes(1);
  });

  it("steps with the mouse's back and forward buttons", () => {
    const paneListing = withHistory("/srv", "/etc");
    render(paneListing, vi.fn());
    const pane = q("transfer-pane-local")!;
    act(() => {
      pane.dispatchEvent(new MouseEvent("mouseup", { button: 3, bubbles: true }));
    });
    expect(paneListing.back).toHaveBeenCalledTimes(1);
    act(() => {
      pane.dispatchEvent(new MouseEvent("mouseup", { button: 4, bubbles: true }));
    });
    expect(paneListing.forward).toHaveBeenCalledTimes(1);
  });
});

describe("TransferPane header (#6662)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderWithControls(headerControls?: React.ReactNode) {
    act(() => {
      root.render(
        <TooltipProvider>
          <DndContext>
            <TransferPane
              side="remote"
              title="build.example.com"
              listing={listing("/srv")}
              onSelectionChange={vi.fn()}
              onCopy={vi.fn()}
              otherTitle="Other"
              onOpenFile={vi.fn()}
              copyBlocker={{ kind: "none" }}
              bookmarkScope={null}
              headerControls={headerControls}
            />
          </DndContext>
        </TooltipProvider>
      );
    });
  }

  it("shows the title when the pane has no header controls", () => {
    renderWithControls();
    const header = container.querySelector(".transfer-pane__header")!;
    expect(header.querySelector(".transfer-pane__title")?.textContent).toBe("build.example.com");
  });

  it("lets a picker replace the title instead of repeating the name beside it", () => {
    renderWithControls(<button data-testid="picker">build.example.com</button>);
    const header = container.querySelector(".transfer-pane__header")!;
    expect(header.querySelector(".transfer-pane__title")).toBeNull();
    expect(header.querySelector("[data-testid=picker]")).not.toBeNull();
    // The title still names the pane for assistive tech.
    expect(q("transfer-pane-remote")?.getAttribute("aria-label")).toBe("build.example.com files");
  });
});
