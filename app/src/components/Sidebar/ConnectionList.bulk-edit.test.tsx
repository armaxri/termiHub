/**
 * "Edit N connections…" (#7231): on a multi-selection the row menu opens the
 * bulk edit dialog for the shared fields — username, jump host, icon color.
 * Differing values show "(mixed)", only changed fields are applied, and the
 * other types are named as skipped for the SSH fields.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { useBulkEditRequest } from "./bulkEditRequest";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import type { AppSettings, SavedConnection } from "@/types/connection";
import { flushAsync } from "@/test/flushAsync";

const apply = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@/store/connectionBulkEdit", () => ({ applyBulkConnectionEdit: apply }));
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

function ssh(id: string, username: string, iconColor?: string): SavedConnection {
  return {
    id,
    name: id,
    folderId: null,
    config: { type: "ssh", config: { host: id, port: 22, username } },
    ...(iconColor ? { iconColor } : {}),
  };
}
const shell: SavedConnection = {
  id: "shell",
  name: "shell",
  folderId: null,
  config: { type: "local", config: { shell: "bash" } },
};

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

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function fieldLabels(): string[] {
  return [...q("bulk-edit-dialog").querySelectorAll("label")].map((l) => l.textContent ?? "");
}

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — Edit N connections… (#7231)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useBulkEditRequest.setState({ selection: [], editIds: null });
    apply.mockClear();
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(connections: SavedConnection[]) {
    seedConnectionsRegion({ folders: [], connections });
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

  async function openBulkEdit(ids: string[]) {
    click(ids[0]);
    for (const id of ids.slice(1)) click(id, { ctrlKey: true });
    openMenu(ids[0]);
    expect(q("context-connection-bulk-edit").textContent).toContain(
      `Edit ${ids.length} connections…`
    );
    expect(q("context-connection-edit")).toBeNull();
    await act(async () => q("context-connection-bulk-edit").click());
    await flushAsync();
  }

  it("publishes the multi-selection for the command palette", async () => {
    await render([ssh("web", "root"), ssh("db", "root")]);
    click("web");
    expect(useBulkEditRequest.getState().selection).toEqual([]);
    click("db", { ctrlKey: true });
    expect(useBulkEditRequest.getState().selection).toEqual(["web", "db"]);
  });

  it("keeps the single Edit on a lone row", async () => {
    await render([ssh("web", "root"), ssh("db", "root")]);
    openMenu("web");
    expect(q("context-connection-edit")).not.toBeNull();
    expect(q("context-connection-bulk-edit")).toBeNull();
  });

  it("marks differing fields (mixed) and shows the shared ones", async () => {
    await render([ssh("web", "root", "red"), ssh("db", "deploy", "red")]);
    await openBulkEdit(["web", "db"]);
    expect(q("bulk-edit-dialog").textContent).toContain("Edit 2 connections");
    const username = q("bulk-edit-username") as HTMLInputElement;
    expect(username.value).toBe("");
    expect(username.placeholder).toBe("(mixed)");
    expect(fieldLabels()).toContain("Username (mixed)");
    expect(fieldLabels()).toContain("Jump host");
    expect(q("icon-color-swatch-red").getAttribute("aria-checked")).toBe("true");
  });

  it("applies only the field the user changed", async () => {
    await render([ssh("web", "root"), ssh("db", "deploy", "red")]);
    await openBulkEdit(["web", "db"]);
    expect(q("bulk-edit-dialog").textContent).toContain("Icon color (mixed)");
    expect(q("icon-color-swatch-default").getAttribute("aria-checked")).toBe("false");
    act(() => q("icon-color-swatch-green").click());
    await act(async () => q("bulk-edit-save").click());
    expect(apply).toHaveBeenCalledWith(["web", "db"], { iconColor: "green" });
    expect(q("bulk-edit-dialog")).toBeNull();
  });

  it("applies a typed username and blocks an empty one", async () => {
    // The connections share one username: an empty one would clear them all.
    await render([ssh("web", "root"), ssh("db", "root")]);
    await openBulkEdit(["web", "db"]);
    const username = q("bulk-edit-username") as HTMLInputElement;
    typeInto(username, " ");
    await act(async () => q("bulk-edit-save").click());
    expect(apply).not.toHaveBeenCalled();
    expect(q("bulk-edit-dialog").textContent).toContain("Enter a username.");
    typeInto(username, "ops");
    await act(async () => q("bulk-edit-save").click());
    expect(apply).toHaveBeenCalledWith(["web", "db"], { username: "ops" });
  });

  it("an emptied (mixed) username is untouched again, not an error (#7328)", async () => {
    await render([ssh("web", "root"), ssh("db", "deploy")]);
    await openBulkEdit(["web", "db"]);
    const username = q("bulk-edit-username") as HTMLInputElement;
    typeInto(username, "o");
    expect(fieldLabels()).toContain("Username");
    typeInto(username, "");
    expect(fieldLabels()).toContain("Username (mixed)");
    expect(username.placeholder).toBe("(mixed)");
    expect(q("bulk-edit-dialog").textContent).not.toContain("Enter a username.");
    // The other field's edit is kept and saved; the usernames stay as they are.
    act(() => q("icon-color-swatch-green").click());
    await act(async () => q("bulk-edit-save").click());
    expect(apply).toHaveBeenCalledWith(["web", "db"], { iconColor: "green" });
  });

  it("puts a touched (mixed) field back with its Back to (mixed) (#7328)", async () => {
    await render([ssh("web", "root"), ssh("db", "deploy", "red")]);
    await openBulkEdit(["web", "db"]);
    // Untouched fields offer nothing to put back.
    expect(q("bulk-edit-reset-username")).toBeNull();
    expect(q("bulk-edit-reset-icon-color")).toBeNull();

    const username = q("bulk-edit-username") as HTMLInputElement;
    typeInto(username, "ops");
    expect(q("bulk-edit-reset-username").textContent).toBe("Back to (mixed)");
    act(() => q("bulk-edit-reset-username").click());
    expect(username.value).toBe("");
    expect(fieldLabels()).toContain("Username (mixed)");
    expect(q("bulk-edit-reset-username")).toBeNull();

    act(() => q("icon-color-swatch-green").click());
    expect(q("bulk-edit-dialog").textContent).not.toContain("Icon color (mixed)");
    act(() => q("bulk-edit-reset-icon-color").click());
    expect(q("bulk-edit-dialog").textContent).toContain("Icon color (mixed)");
    expect(q("icon-color-swatch-green").getAttribute("aria-checked")).toBe("false");

    await act(async () => q("bulk-edit-save").click());
    expect(apply).not.toHaveBeenCalled();
  });

  it("offers no Back to (mixed) on a field the connections share (#7328)", async () => {
    await render([ssh("web", "root", "red"), ssh("db", "root", "red")]);
    await openBulkEdit(["web", "db"]);
    typeInto(q("bulk-edit-username") as HTMLInputElement, "ops");
    act(() => q("icon-color-swatch-green").click());
    expect(q("bulk-edit-reset-username")).toBeNull();
    expect(q("bulk-edit-reset-icon-color")).toBeNull();
  });

  it("saves nothing when nothing was changed", async () => {
    await render([ssh("web", "root"), ssh("db", "deploy")]);
    await openBulkEdit(["web", "db"]);
    await act(async () => q("bulk-edit-save").click());
    expect(apply).not.toHaveBeenCalled();
  });

  it("says which connections keep their username and jump host", async () => {
    await render([ssh("web", "root"), shell]);
    await openBulkEdit(["web", "shell"]);
    expect(q("bulk-edit-skip-note").textContent).toBe(
      "Username and jump host apply to the 1 SSH connection only. “shell” keeps its; the icon color applies to all."
    );
  });

  it("offers only the icon color when none is SSH", async () => {
    await render([shell, { ...shell, id: "zsh", name: "zsh" }]);
    await openBulkEdit(["shell", "zsh"]);
    expect(q("bulk-edit-username")).toBeNull();
    expect(q("bulk-edit-jump-host")).toBeNull();
    expect(q("bulk-edit-skip-note").textContent).toContain(
      "None of these connections has a username or jump host."
    );
  });
});
