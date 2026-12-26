/**
 * Tests for jump-host delete protection (#941).
 *
 * Deleting a connection that other connections reference as a saved jump host
 * must warn first (it would break their chains). Every delete now goes through
 * the undoable delete (#6837); a referenced one always confirms, even after the
 * "don't ask again" opt-out, and never offers that opt-out.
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
import type { SavedConnection, JumpHostConfig } from "@/types/connection";

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const baseSettings = {
  version: "1",
  externalConnectionFiles: [] as [],
  powerMonitoringEnabled: false,
  fileBrowserEnabled: false,
  experimentalFeaturesEnabled: false,
};

const ref = (connectionId: string): JumpHostConfig => ({
  connectionId,
  host: "",
  port: 22,
  username: "",
  authMethod: "key",
});

function sshConnection(id: string, settings: Record<string, unknown> = {}): SavedConnection {
  return {
    id,
    name: id,
    folderId: null,
    config: { type: "ssh", config: { host: "target", username: "deploy", ...settings } },
  };
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — jump-host delete protection", () => {
  let container: HTMLDivElement;
  let root: Root;
  let deleteConnectionsWithUndo: Mock<(connectionIds: readonly string[]) => void>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    deleteConnectionsWithUndo = vi.fn<(connectionIds: readonly string[]) => void>();
    useAppStore.setState({ deleteConnectionsWithUndo });
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderWith(connections: SavedConnection[]) {
    seedConnectionsRegion({ connections });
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

  function clickDelete(id: string) {
    const trigger = q(`connection-item-${id}`);
    expect(trigger).not.toBeNull();
    act(() => trigger.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));
    const del = q("context-connection-delete");
    expect(del).not.toBeNull();
    act(() => del.click());
  }

  it("warns before deleting a connection used as a jump host", async () => {
    await renderWith([
      sshConnection("bastion"),
      sshConnection("app-server", { proxyJump: [ref("bastion")] }),
    ]);
    clickDelete("bastion");

    const dialog = q("confirm-delete-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("used as a jump host");
    expect(dialog.textContent).toContain("app-server");
    // Not deleted until confirmed.
    expect(deleteConnectionsWithUndo).not.toHaveBeenCalled();

    act(() => q("confirm-delete-confirm").click());
    expect(deleteConnectionsWithUndo).toHaveBeenCalledWith(["bastion"]);
  });

  it("cancelling the warning leaves the connection in place", async () => {
    await renderWith([
      sshConnection("bastion"),
      sshConnection("app-server", { proxyJump: [ref("bastion")] }),
    ]);
    clickDelete("bastion");
    act(() => q("confirm-delete-cancel").click());
    expect(q("confirm-delete-dialog")).toBeNull();
    expect(deleteConnectionsWithUndo).not.toHaveBeenCalled();
  });

  it("confirms before deleting an unreferenced connection (no silent delete)", async () => {
    await renderWith([
      sshConnection("lonely"),
      sshConnection("app-server", { proxyJump: [ref("bastion")] }),
    ]);
    clickDelete("lonely");

    const dialog = q("confirm-delete-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("lonely");
    expect(dialog.textContent).not.toContain("used as a jump host");
    // Not deleted until confirmed.
    expect(deleteConnectionsWithUndo).not.toHaveBeenCalled();

    act(() => q("confirm-delete-confirm").click());
    expect(deleteConnectionsWithUndo).toHaveBeenCalledWith(["lonely"]);
  });

  it("cancelling an ordinary delete leaves the connection in place", async () => {
    await renderWith([sshConnection("lonely")]);
    clickDelete("lonely");
    act(() => q("confirm-delete-cancel").click());
    expect(q("confirm-delete-dialog")).toBeNull();
    expect(deleteConnectionsWithUndo).not.toHaveBeenCalled();
  });

  it("warns before deleting a connection used as a file-transfer route (#4380)", async () => {
    const vnc: SavedConnection = {
      id: "office-desktop",
      name: "office-desktop",
      folderId: null,
      config: { type: "vnc", config: { host: "office-pc", fileTransferVia: "tiger" } },
    };
    await renderWith([sshConnection("tiger"), vnc]);
    clickDelete("tiger");

    const dialog = q("confirm-delete-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain(
      "used as the file-transfer route by 1 other connection: “office-desktop”."
    );
    expect(dialog.textContent).toContain("office-desktop");
    expect(dialog.textContent).not.toContain("used as a jump host");
    expect(deleteConnectionsWithUndo).not.toHaveBeenCalled();

    act(() => q("confirm-delete-confirm").click());
    expect(deleteConnectionsWithUndo).toHaveBeenCalledWith(["tiger"]);
  });

  it("names both jump-host and file-route dependents (#4380)", async () => {
    const vnc: SavedConnection = {
      id: "office-desktop",
      name: "office-desktop",
      folderId: null,
      config: { type: "vnc", config: { host: "office-pc", fileTransferVia: "bastion" } },
    };
    await renderWith([
      sshConnection("bastion"),
      sshConnection("app-server", { proxyJump: [ref("bastion")] }),
      vnc,
    ]);
    clickDelete("bastion");

    const text = q("confirm-delete-dialog").textContent ?? "";
    expect(text).toContain("used as a jump host by 1 other connection: “app-server”.");
    expect(text).toContain(
      "It is also used as the file-transfer route by 1 other connection: “office-desktop”."
    );
  });

  it("never offers the opt-out on a referenced delete, and asks even after it (#6837)", async () => {
    seedSettings({ ...baseSettings, confirmUndoableDelete: false });
    await renderWith([
      sshConnection("bastion"),
      sshConnection("app-server", { proxyJump: [ref("bastion")] }),
    ]);
    clickDelete("bastion");
    expect(q("confirm-delete-dialog")).not.toBeNull();
    expect(q("confirm-delete-dialog").textContent).not.toContain("cannot be undone");
    expect(q("confirm-delete-dont-ask-again")).toBeNull();
    expect(deleteConnectionsWithUndo).not.toHaveBeenCalled();
  });
});
