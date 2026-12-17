/**
 * The one row menu of the Connections tree (#7966): a connection and a folder
 * open the same menu by right-click, by their "…" button and by Shift+F10,
 * with the shared words. F2 renames a connection in place (Enter saves,
 * Escape cancels, leaving the field saves a changed name), and Delete starts
 * the shared confirmed delete.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import React, { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import type { AppSettings, ConnectionFolder, SavedConnection } from "@/types/connection";
import {
  chooseMenuItem,
  expectOneRowMenu,
  keyDown,
  openMenuEntries,
  pressOnRow,
  renameField,
  rightClick,
  typeIn,
} from "@/test/rowMenuContract";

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

const work: ConnectionFolder = { id: "work", name: "Work", parentId: null, isExpanded: true };
function conn(id: string, folderId: string | null = null): SavedConnection {
  return { id, name: `Conn ${id}`, folderId, config: { type: "local", config: {} } };
}
const CONNECTIONS = [conn("a", "work"), conn("b"), conn("c")];

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const connRow = (id: string) => q(`connection-item-${id}`)!;
const folderRow = (id: string) => q(`folder-toggle-${id}`)!;
/** A menu entry's words without the key hint after them. */
const words = (entry: string) => entry.replace(/(Enter|F2|Delete|⌘.|Ctrl\+.)$/, "");

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — one row menu (#7966)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let updateConnection: Mock<(c: SavedConnection) => Promise<string | null>>;
  let openConnectionEditorTab: Mock<(id: string) => void>;
  let deleteConnectionsWithUndo: Mock<(ids: readonly string[]) => void>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    updateConnection = vi.fn((c: SavedConnection) => Promise.resolve(c.id));
    openConnectionEditorTab = vi.fn();
    deleteConnectionsWithUndo = vi.fn();
    useAppStore.setState({ updateConnection, openConnectionEditorTab, deleteConnectionsWithUndo });
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render() {
    seedConnectionsRegion({ folders: [work], connections: CONNECTIONS });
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

  it("a connection opens one menu three ways, in the shared words", async () => {
    await render();
    const entries = expectOneRowMenu(connRow("b")).map(words);
    expect(entries).toEqual(expect.arrayContaining(["Edit…", "Rename", "Duplicate", "Delete…"]));
    expect(entries.indexOf("Rename")).toBe(entries.indexOf("Edit…") + 1);
    expect(q("connection-more-b")).not.toBeNull();
  });

  it("a folder opens one menu three ways, ending in Delete folder…", async () => {
    await render();
    const entries = expectOneRowMenu(folderRow("work")).map(words);
    expect(entries).toContain("Rename");
    expect(entries[entries.length - 1]).toBe("Delete folder…");
    expect(q("folder-more-work")).not.toBeNull();
  });

  it("F2 renames in place; Enter saves and focus is back on the row", async () => {
    await render();
    pressOnRow(connRow("b"), "F2");
    expect(openConnectionEditorTab).not.toHaveBeenCalled();
    const field = renameField()!;
    expect(field.value).toBe("Conn b");
    typeIn(field, "Web");
    keyDown(field, "Enter");
    await flushAsync();
    expect(updateConnection).toHaveBeenCalledWith({ ...conn("b"), name: "Web" });
    expect(renameField()).toBeNull();
    expect(document.activeElement).toBe(connRow("b"));
  });

  it("Escape cancels the rename and saves nothing", async () => {
    await render();
    pressOnRow(connRow("b"), "F2");
    typeIn(renameField()!, "Web");
    keyDown(renameField()!, "Escape");
    await flushAsync();
    expect(renameField()).toBeNull();
    expect(updateConnection).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(connRow("b"));
  });

  it("leaving the field saves a changed name", async () => {
    await render();
    pressOnRow(connRow("b"), "F2");
    typeIn(renameField()!, "Web");
    act(() => renameField()!.blur());
    await flushAsync();
    expect(updateConnection).toHaveBeenCalledWith({ ...conn("b"), name: "Web" });
  });

  it("refuses a name a sibling already has, as the editor does", async () => {
    await render();
    pressOnRow(connRow("b"), "F2");
    typeIn(renameField()!, "conn C");
    keyDown(renameField()!, "Enter");
    await flushAsync();
    expect(updateConnection).not.toHaveBeenCalled();
    expect(q("inline-rename-error")?.textContent).toContain("already exists in this folder");
  });

  it("the menu's Rename starts the same inline rename", async () => {
    await render();
    rightClick(connRow("b"));
    chooseMenuItem("context-connection-rename");
    await flushAsync();
    expect(renameField()?.value).toBe("Conn b");
  });

  it("Edit… still opens the editor", async () => {
    await render();
    rightClick(connRow("b"));
    chooseMenuItem("context-connection-edit");
    expect(openConnectionEditorTab).toHaveBeenCalledWith("b");
  });

  it("Delete asks with Don't ask again, then deletes with Undo", async () => {
    await render();
    pressOnRow(connRow("b"), "Delete");
    await flushAsync();
    expect(q("confirm-delete-dialog")).not.toBeNull();
    expect(q("confirm-delete-dont-ask-again")).not.toBeNull();
    act(() => q("confirm-delete-confirm")!.click());
    await flushAsync();
    // The store hides the row and offers Undo (#7909).
    expect(deleteConnectionsWithUndo).toHaveBeenCalledWith(["b"]);
  });

  it("the menu's Delete… starts the same confirmed delete", async () => {
    await render();
    rightClick(connRow("c"));
    expect(openMenuEntries().map(words)).toContain("Delete…");
    chooseMenuItem("context-connection-delete");
    await flushAsync();
    expect(q("confirm-delete-dialog")?.textContent).toContain("Conn c");
  });
});
