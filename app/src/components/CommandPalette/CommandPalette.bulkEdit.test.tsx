/**
 * The palette's "Edit N connections…" (#7231): offered for the connection
 * tree's multi-selection; it opens the bulk edit dialog for those connections.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { useBulkEditRequest } from "@/components/Sidebar/bulkEditRequest";
import { CommandPalette } from "./CommandPalette";
import { clearPaletteRecents } from "./paletteRecents";

vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: vi.fn() }),
}));

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const ITEM = "command-palette-item-command:bulk-edit-connections";

function typeInto(value: string) {
  const input = q("command-palette-input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function enter() {
  act(() => {
    q("command-palette-input")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
  });
}

async function render() {
  seedConnectionsRegion({ connections: [] });
  await act(async () => root.render(React.createElement(CommandPalette)));
  await flushAsync();
}

setupConnectionsRegion();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  clearPaletteRecents();
  useBulkEditRequest.setState({ selection: [], editIds: null });
  useAppStore.setState({ ...useAppStore.getInitialState(), commandPaletteOpen: true });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("CommandPalette — Edit N connections… (#7231)", () => {
  it("names the selection's size and opens the bulk edit for it", async () => {
    useBulkEditRequest.setState({ selection: ["web", "db", "cache"] });
    await render();
    typeInto("bulk edit");
    expect(q(ITEM)?.textContent).toContain("Edit 3 connections…");
    enter();
    expect(useBulkEditRequest.getState().editIds).toEqual(["web", "db", "cache"]);
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("is unavailable without a multi-selection, and says why", async () => {
    await render();
    typeInto("edit selected connections");
    expect(q(ITEM)?.getAttribute("aria-disabled")).toBe("true");
    expect(q("command-palette-reason-command:bulk-edit-connections")?.textContent).toBe(
      "Blocked · Select two or more connections in the tree"
    );
  });
});
