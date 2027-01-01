/**
 * Safe, visible, keyboard-reachable multi-select in the Connections tree (#6838).
 *
 * - A bulk action only ever touches rows the user can see as selected: rows the
 *   filter or a collapsed folder hides drop out of the selection.
 * - A "N selected · Clear" line shows the count; the row menu names it
 *   ("Delete 3 connections", "Move 3 to folder") and hides the one-row items
 *   (Move up / down).
 * - The bulk confirm names its rows: the first five, then "+N more".
 * - Keyboard: Shift+Up/Down extends, Ctrl/Cmd+Space toggles, Ctrl/Cmd+A selects
 *   the visible connections; the tree is `aria-multiselectable`.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import type { AppSettings, ConnectionFolder, SavedConnection } from "@/types/connection";
import { flushAsync } from "@/test/flushAsync";
import { pressEnterOn } from "@/test/keyboardActivate";

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const baseSettings: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: false,
  fileBrowserEnabled: false,
  experimentalFeaturesEnabled: false,
};

function conn(id: string, folderId: string | null = null): SavedConnection {
  return { id, name: id, folderId, config: { type: "local", config: { shell: "bash" } } };
}

const lab = (isExpanded: boolean): ConnectionFolder => ({
  id: "Lab",
  name: "Lab",
  parentId: null,
  isExpanded,
});

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const row = (id: string) => q(`connection-item-${id}`);

function click(id: string, mods: MouseEventInit = {}) {
  act(() => {
    row(id).dispatchEvent(new MouseEvent("click", { bubbles: true, ...mods }));
  });
}

function openMenu(id: string) {
  act(() => {
    row(id).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
}

function press(el: HTMLElement, key: string, mods: KeyboardEventInit = {}) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...mods }));
  });
}

function typeFilter(value: string) {
  const input = q("connection-filter-input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function selectedIds(): string[] {
  return [...document.querySelectorAll('[role="treeitem"][aria-selected="true"]')]
    .map((el) => el.getAttribute("data-testid")?.replace("connection-item-", "") ?? "")
    .filter(Boolean);
}

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — safe multi-select (#6838)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let deleteConnectionsWithUndo: Mock<(ids: readonly string[]) => void>;
  let bulkMoveConnectionsToFolder: Mock<(ids: string[], folderId: string | null) => void>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    deleteConnectionsWithUndo = vi.fn<(ids: readonly string[]) => void>();
    bulkMoveConnectionsToFolder = vi.fn<(ids: string[], folderId: string | null) => void>();
    useAppStore.setState({ deleteConnectionsWithUndo, bulkMoveConnectionsToFolder });
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(connections: SavedConnection[], folders: ConnectionFolder[] = []) {
    seedConnectionsRegion({ folders, connections });
    await act(async () =>
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(ConnectionList),
        })
      )
    );
    await flushAsync();
  }

  it("a filter drops hidden rows, so delete reaches only the visible selection", async () => {
    await render([conn("web01"), conn("web02"), conn("db01"), conn("db02"), conn("cache01")]);
    click("web01");
    for (const id of ["web02", "db01", "db02", "cache01"]) click(id, { ctrlKey: true });
    expect(q("connection-selection-count").textContent).toContain("5 selected");

    typeFilter("web");
    expect(q("connection-selection-count").textContent).toContain("2 selected");

    openMenu("web01");
    expect(q("context-connection-delete").textContent).toContain("Delete 2 connections");
    act(() => q("context-connection-delete").click());
    const dialog = q("confirm-delete-dialog");
    expect(dialog.textContent).toContain("Delete 2 connections?");
    expect(dialog.textContent).toContain("“web01”, “web02”. You can undo it right after.");
    expect(dialog.textContent).not.toContain("db01");
    act(() => q("confirm-delete-confirm").click());
    expect(deleteConnectionsWithUndo).toHaveBeenCalledWith(["web01", "web02"]);

    // Clearing the filter does not bring the hidden rows back into the selection.
    typeFilter("");
    expect(selectedIds()).not.toContain("db01");
  });

  it("collapsing a folder drops its rows from the selection", async () => {
    await render([conn("a", "Lab"), conn("b", "Lab"), conn("c")], [lab(true)]);
    click("a");
    click("b", { ctrlKey: true });
    click("c", { ctrlKey: true });
    expect(q("connection-selection-count").textContent).toContain("3 selected");

    await act(async () => seedConnectionsRegion({ folders: [lab(false)] }));
    expect(q("connection-selection-count")).toBeNull();
    openMenu("c");
    act(() => q("context-connection-delete").click());
    expect(q("confirm-delete-dialog").textContent).toContain("Delete connection “c”?");
  });

  it("a filter that leaves one row turns the selection back into a single row", async () => {
    await render([conn("a"), conn("b"), conn("c")], [lab(true)]);
    click("a");
    click("b", { ctrlKey: true });
    click("c", { ctrlKey: true });
    typeFilter("a");
    // "a" alone is left: a plain single-row move, not a bulk one.
    expect(q("connection-selection-count")).toBeNull();
    typeFilter("");
    click("a");
    click("b", { ctrlKey: true });
    openMenu("b");
    expect(q("context-connection-move-folder").textContent).toContain("Move 2 to folder");
  });

  it("menu names the count and hides one-row items in a multi-selection", async () => {
    await render([conn("a"), conn("b"), conn("c"), conn("d")]);
    openMenu("a");
    // The label alone, without the Delete key hint beside it (#7173).
    const deleteItem = q("context-connection-delete").cloneNode(true) as HTMLElement;
    deleteItem.querySelector(".ui-menu__shortcut")?.remove();
    expect(deleteItem.textContent?.trim()).toBe("Delete…");
    expect(q("context-connection-duplicate")).not.toBeNull();
    expect(q("context-connection-move-up")).not.toBeNull();
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });

    click("a");
    click("b", { ctrlKey: true });
    click("c", { ctrlKey: true });
    openMenu("b");
    expect(q("context-connection-delete").textContent).toContain("Delete 3 connections");
    expect(q("context-connection-move-folder").textContent).toContain("Move 3 to folder");
    // Duplicate and Copy act on the whole selection (#6841).
    expect(q("context-connection-duplicate").textContent).toContain("Duplicate 3 connections");
    expect(q("context-connection-copy").textContent).toContain("Copy 3 connections");
    expect(q("context-connection-move-up")).toBeNull();
  });

  it("the count line's Clear empties the selection", async () => {
    await render([conn("a"), conn("b"), conn("c")]);
    click("a");
    click("b", { ctrlKey: true });
    click("c", { ctrlKey: true });
    expect(q("connection-selection-count").textContent).toContain("3 selected");
    act(() => q("connection-selection-clear").click());
    expect(q("connection-selection-count")).toBeNull();
    expect(selectedIds()).toEqual([]);
  });

  it("a keyboard Clear puts focus back on the tree's roving row (#10019)", async () => {
    await render([conn("a"), conn("b"), conn("c")]);
    act(() => row("a").focus());
    click("a");
    act(() => row("b").focus());
    click("b", { shiftKey: true });
    expect(selectedIds()).toEqual(["a", "b"]);
    pressEnterOn(q("connection-selection-clear"));
    expect(q("connection-selection-count")).toBeNull();
    const active = document.activeElement as HTMLElement;
    expect(active.getAttribute("role")).toBe("treeitem");
    expect(active.closest('[role="tree"]')).not.toBeNull();
    expect(active).toBe(row("b"));
    expect(active.tabIndex).toBe(0);
  });

  it("the bulk confirm lists five names, then +N more", async () => {
    const ids = ["n1", "n2", "n3", "n4", "n5", "n6", "n7"];
    await render(ids.map((id) => conn(id)));
    click("n1");
    click("n7", { shiftKey: true });
    openMenu("n3");
    act(() => q("context-connection-delete").click());
    expect(q("confirm-delete-dialog").textContent).toContain(
      "“n1”, “n2”, “n3”, “n4”, “n5” +2 more."
    );
  });

  describe("keyboard", () => {
    it("Shift+Down / Shift+Up extend the selection from the focused row", async () => {
      await render([conn("a"), conn("b"), conn("c"), conn("d")]);
      act(() => row("b").focus());
      press(row("b"), "ArrowDown", { shiftKey: true });
      press(row("c"), "ArrowDown", { shiftKey: true });
      expect(selectedIds()).toEqual(["b", "c", "d"]);
      expect(document.activeElement).toBe(row("d"));
      press(row("d"), "ArrowUp", { shiftKey: true });
      expect(selectedIds()).toEqual(["b", "c"]);
    });

    it("Ctrl/Cmd+Space toggles the focused row without connecting", async () => {
      await render([conn("a"), conn("b"), conn("c")]);
      click("a");
      press(row("c"), " ", { ctrlKey: true });
      expect(selectedIds()).toEqual(["a", "c"]);
      press(row("a"), " ", { metaKey: true });
      expect(selectedIds()).toEqual(["c"]);
      // Toggling never opened a terminal tab.
      expect(Object.keys(useAppStore.getState().tabContent)).toEqual([]);
    });

    it("Ctrl/Cmd+A selects only the connections the tree shows", async () => {
      await render([conn("web01"), conn("web02"), conn("db01")]);
      typeFilter("web");
      press(row("web01"), "a", { ctrlKey: true });
      expect(selectedIds()).toEqual(["web01", "web02"]);
      expect(q("connection-selection-count").textContent).toContain("2 selected");
    });

    it("plain arrows move focus without changing the selection", async () => {
      await render([conn("a"), conn("b"), conn("c")]);
      click("a");
      click("b", { ctrlKey: true });
      press(row("b"), "ArrowDown");
      expect(selectedIds()).toEqual(["a", "b"]);
    });

    it("the tree is aria-multiselectable", async () => {
      await render([conn("a")]);
      expect(document.querySelector('[role="tree"]')!.getAttribute("aria-multiselectable")).toBe(
        "true"
      );
    });
  });

  it("announces the count through a region mounted before any selection, and the clear (#9722)", async () => {
    await render([conn("a"), conn("b"), conn("c")]);
    const region = q("connection-selection-announcement");
    expect(region).not.toBeNull();
    expect(region.textContent).toBe("");
    click("a");
    click("b", { ctrlKey: true });
    expect(q("connection-selection-announcement")).toBe(region);
    expect(region.textContent).toBe("2 connections selected");
    act(() => q("connection-selection-clear").click());
    expect(q("connection-selection-announcement")).toBe(region);
    expect(region.textContent).toBe("Selection cleared");
  });
});
