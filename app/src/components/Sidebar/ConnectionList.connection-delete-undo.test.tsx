/**
 * Connection delete with Undo (#6837): every connection delete — the menu and
 * the Delete / Backspace keys, single or a selection — runs the undoable
 * delete. A single unreferenced delete confirms with the shared "don't ask
 * again" opt-out (like a folder, #5158) and skips the dialog once opted out; a
 * bulk delete always confirms and never offers the opt-out. The copy no longer
 * says "This cannot be undone". The store side (deferred commit, credentials,
 * sweep) is covered in `appStore.connectionDeleteUndo.test.ts`.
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
import type { AppSettings, SavedConnection } from "@/types/connection";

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

function local(id: string): SavedConnection {
  return { id, name: id, folderId: null, config: { type: "local", config: { shell: "bash" } } };
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — connection delete with Undo (#6837)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let deleteConnectionsWithUndo: Mock<(ids: readonly string[]) => void>;
  let updateSettings: Mock<(settings: AppSettings) => Promise<void>>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    deleteConnectionsWithUndo = vi.fn<(ids: readonly string[]) => void>();
    updateSettings = vi.fn<(settings: AppSettings) => Promise<void>>(() => Promise.resolve());
    useAppStore.setState({ deleteConnectionsWithUndo, updateSettings });
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render() {
    seedConnectionsRegion({ connections: [local("web01"), local("db01"), local("cache01")] });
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

  function menuDelete(id: string) {
    act(() =>
      q(`connection-item-${id}`).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }))
    );
    act(() => q("context-connection-delete").click());
  }

  function selectTwo() {
    act(() => q("connection-item-web01").click());
    act(() =>
      q("connection-item-db01").dispatchEvent(
        new MouseEvent("click", { ctrlKey: true, bubbles: true })
      )
    );
  }

  it("a single delete confirms with the opt-out and no 'cannot be undone'", async () => {
    await render();
    menuDelete("db01");
    const dialog = q("confirm-delete-dialog");
    expect(dialog.textContent).toContain("Delete connection “db01”?");
    expect(dialog.textContent).toContain("You can undo it right after.");
    expect(dialog.textContent).not.toContain("cannot be undone");
    expect(q("confirm-delete-dont-ask-again")).not.toBeNull();
    expect(deleteConnectionsWithUndo).not.toHaveBeenCalled();

    act(() => q("confirm-delete-confirm").click());
    expect(deleteConnectionsWithUndo).toHaveBeenCalledWith(["db01"]);
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("persists the shared opt-out when confirmed with the box ticked", async () => {
    await render();
    menuDelete("db01");
    act(() => q("confirm-delete-dont-ask-again").click());
    act(() => q("confirm-delete-confirm").click());
    expect(deleteConnectionsWithUndo).toHaveBeenCalledWith(["db01"]);
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ confirmUndoableDelete: false })
    );
  });

  it("a single delete skips the dialog once opted out", async () => {
    seedSettings({ ...baseSettings, confirmUndoableDelete: false });
    await render();
    menuDelete("db01");
    expect(q("confirm-delete-dialog")).toBeNull();
    expect(deleteConnectionsWithUndo).toHaveBeenCalledWith(["db01"]);
  });

  it("a bulk delete always confirms, without the opt-out, and deletes the selection", async () => {
    seedSettings({ ...baseSettings, confirmUndoableDelete: false });
    await render();
    selectTwo();
    menuDelete("db01");
    const dialog = q("confirm-delete-dialog");
    expect(dialog.textContent).toContain("Delete 2 connections?");
    expect(dialog.textContent).not.toContain("cannot be undone");
    expect(q("confirm-delete-dont-ask-again")).toBeNull();

    act(() => q("confirm-delete-confirm").click());
    expect(deleteConnectionsWithUndo).toHaveBeenCalledTimes(1);
    expect([...deleteConnectionsWithUndo.mock.calls[0][0]].sort()).toEqual(["db01", "web01"]);
  });

  it("Cancel deletes nothing", async () => {
    await render();
    selectTwo();
    menuDelete("db01");
    act(() => q("confirm-delete-cancel").click());
    expect(q("confirm-delete-dialog")).toBeNull();
    expect(deleteConnectionsWithUndo).not.toHaveBeenCalled();
  });
});
