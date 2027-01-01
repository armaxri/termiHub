/**
 * A transfer pane's type-ahead and the ← / → key that moves between the two
 * panes' lists (#7175).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { DndContext } from "@dnd-kit/core";
import type { FileEntry } from "@/types/connection";

vi.mock("@/components/Sidebar/FileBookmarksMenu", () => ({
  FileBookmarksSubmenu: () => null,
  FileBookmarksManageDialog: () => null,
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { pressEnterOn } from "@/test/keyboardActivate";
import { TransferPane } from "./TransferPane";
import type { PaneListing } from "./usePaneListing";

setupVirtualListSizing({
  listClass: "transfer-pane__list",
  innerClass: "transfer-pane__list-inner",
  height: 280,
});

function entry(name: string, isDirectory = false): FileEntry {
  return {
    name,
    path: `/home/${name}`,
    isDirectory,
    size: 1,
    modified: "",
    permissions: null,
  } as FileEntry;
}

function makeListing(entries: FileEntry[]): PaneListing {
  return {
    path: "/home",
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

// Sorted, folders first: docs, a.txt, b.txt, bin, my file, my-notes.
const ENTRIES = [
  entry("b.txt"),
  entry("a.txt"),
  entry("bin"),
  entry("docs", true),
  entry("my file"),
  entry("my-notes"),
];

let container: HTMLDivElement;
let root: Root;
let now = 1_000_000;
/** Whether the remote pane shows its "pick a session" placeholder instead of a list. */
let remotePlaceholder = false;

function Pane({ side }: { side: "local" | "remote" }) {
  const [, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [listing] = useState(() => makeListing(ENTRIES));
  const isRemote = side === "remote";
  return (
    <TransferPane
      side={side}
      title={isRemote ? "Remote" : "Local"}
      listing={listing}
      onSelectionChange={setSelected}
      onCopy={vi.fn()}
      otherTitle="Other"
      onOpenFile={vi.fn()}
      copyBlocker={{ kind: "none" }}
      bookmarkScope={null}
      headerControls={
        isRemote && remotePlaceholder ? (
          <button type="button" data-testid="remote-picker">
            Pick a session
          </button>
        ) : undefined
      }
      placeholder={isRemote && remotePlaceholder ? "Pick a session" : undefined}
    />
  );
}

/** Both panes, as the transfer view lays them out. */
function View() {
  return (
    <TooltipProvider>
      <DndContext>
        <div className="transfer-view__panes">
          <Pane side="local" />
          <Pane side="remote" />
        </div>
      </DndContext>
    </TooltipProvider>
  );
}

async function render() {
  await act(async () => root.render(<View />));
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

/** The cursor row (the roving tab stop) of a pane's list. */
const cursorRow = (side: "local" | "remote") =>
  q(`transfer-pane-${side}-list`)!.querySelector<HTMLElement>('[role="option"][tabindex="0"]');

/** The name on the cursor row of a pane's list. */
function cursorName(side: "local" | "remote"): string | undefined {
  return cursorRow(side)?.dataset.testid?.replace(`transfer-pane-${side}-row-`, "");
}

const selectedNames = (side: "local" | "remote") =>
  Array.from(
    q(`transfer-pane-${side}-list`)!.querySelectorAll<HTMLElement>("[aria-selected=true]")
  ).map((r) => r.dataset.testid!.replace(`transfer-pane-${side}-row-`, ""));

async function press(k: string, init: KeyboardEventInit = {}) {
  const target = document.activeElement as HTMLElement;
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...init }));
  });
}

/** Type `text` one key at a time, 100 ms apart (inside the type-ahead window). */
async function typeKeys(text: string) {
  for (const ch of text) {
    now += 100;
    await press(ch);
  }
}

beforeEach(() => {
  remotePlaceholder = false;
  now = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  useAppStore.setState((s) => ({ layoutConfig: { ...s.layoutConfig, showHiddenFiles: false } }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("TransferPane type-ahead (#7175)", () => {
  it("jumps to the row whose name starts with the typed letters", async () => {
    await render();
    cursorRow("local")!.focus();
    expect(cursorName("local")).toBe("docs");
    await typeKeys("bi");
    expect(cursorName("local")).toBe("bin");
    expect(selectedNames("local")).toEqual(["bin"]);
  });

  it("steps through matches on a repeated letter and starts over after a pause", async () => {
    await render();
    cursorRow("local")!.focus();
    await typeKeys("b");
    expect(cursorName("local")).toBe("b.txt");
    now += 1000;
    await press("b");
    expect(cursorName("local")).toBe("bin");
    now += 1000;
    await press("A"); // case-insensitive
    expect(cursorName("local")).toBe("a.txt");
  });

  it("lets Space join a name being typed but toggle the row otherwise", async () => {
    await render();
    cursorRow("local")!.focus();
    await typeKeys("my f");
    expect(cursorName("local")).toBe("my file");
    expect(selectedNames("local")).toEqual(["my file"]);
    now += 1000;
    await press(" ");
    expect(selectedNames("local")).toEqual([]);
  });

  it("leaves Ctrl/Cmd and Alt letters to their own keys", async () => {
    await render();
    cursorRow("local")!.focus();
    await press("b", { altKey: true });
    await press("b", { metaKey: true });
    expect(cursorName("local")).toBe("docs");
  });
});

describe("TransferPane selection line (#10047)", () => {
  it("shows 'N selected' above the rows, under the column header", async () => {
    await render();
    cursorRow("local")!.focus();
    await press("a", { ctrlKey: true });
    const line = q("transfer-pane-local-selected-count")!;
    const list = q("transfer-pane-local-list")!;
    const header = list.closest("section")!.querySelector(".file-browser__columns")!;
    expect(line.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(header.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a keyboard Clear puts focus back on the list's cursor row (#10019)", async () => {
    await render();
    const cursor = cursorRow("local")!;
    cursor.focus();
    await press("a", { ctrlKey: true });
    expect(selectedNames("local").length).toBeGreaterThan(1);
    pressEnterOn(q("transfer-pane-local-selected-clear")!);
    await act(async () => {});
    expect(q("transfer-pane-local-selected-count")).toBeNull();
    expect(selectedNames("local")).toEqual([]);
    expect(document.activeElement).toBe(cursorRow("local"));
  });
});

describe("TransferPane pane switch (#7175)", () => {
  it("moves between the two lists with ← / → and keeps each cursor", async () => {
    await render();
    cursorRow("local")!.focus();
    await typeKeys("bi");
    await press("ArrowRight");
    expect(document.activeElement).toBe(cursorRow("remote"));
    expect(
      q("transfer-pane-remote-list")!.querySelector('[role="listbox"]')!.getAttribute("aria-label")
    ).toBe("Remote: /home");
    await press("End");
    expect(cursorName("remote")).toBe("my-notes");
    await press("ArrowLeft");
    expect(document.activeElement).toBe(cursorRow("local"));
    expect(cursorName("local")).toBe("bin");
    expect(cursorName("remote")).toBe("my-notes");
  });

  it("ignores the arrow pointing at its own pane and every modified arrow", async () => {
    await render();
    const local = cursorRow("local")!;
    local.focus();
    await press("ArrowLeft");
    for (const mod of ["altKey", "metaKey", "ctrlKey", "shiftKey"] as const) {
      await press("ArrowRight", { [mod]: true });
    }
    expect(document.activeElement).toBe(local);
  });

  it("lands on the remote pane's picker while it has no list", async () => {
    remotePlaceholder = true;
    await render();
    cursorRow("local")!.focus();
    await press("ArrowRight");
    expect(document.activeElement).toBe(q("remote-picker"));
  });

  it("declares the arrows in aria-keyshortcuts", async () => {
    await render();
    const keys = cursorRow("local")!.getAttribute("aria-keyshortcuts")!.split(" ");
    expect(keys).toEqual(expect.arrayContaining(["ArrowLeft", "ArrowRight"]));
  });
});

describe("TransferPane search folds where the panes stack (#9061)", () => {
  it.each(["local", "remote"] as const)(
    "the %s pane's search is the shared foldable one, in the path and action bar",
    async (side) => {
      await render();
      const toggle = q(`transfer-pane-${side}-filter-toggle`)!;
      const field = q(`transfer-pane-${side}-filter`) as HTMLInputElement;
      const row = field.closest(".sidebar-search")!;
      expect(row.classList.contains("sidebar-search--folded")).toBe(true);
      // The toolbar and the search share one bar, so stacked they share a line.
      const bar = row.parentElement!;
      expect(bar.classList.contains("transfer-pane__bars")).toBe(true);
      expect(bar.querySelector(".transfer-pane__toolbar")).not.toBeNull();
      expect(toggle.getAttribute("aria-label")).toBe("Search files");
      expect(field.getAttribute("aria-label")).toBe("Search files");

      await act(async () => toggle.click());
      expect(row.classList.contains("sidebar-search--folded")).toBe(false);
      expect(document.activeElement).toBe(field);
    }
  );
});
