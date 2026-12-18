/**
 * Inline connection rename in the Connections tree (#7966): a desktop
 * connection's id is its name, so the backend re-ids a renamed connection.
 * Focus follows the re-keyed row as soon as it shows, before the save
 * resolves: the old row goes first, and focus lost on it would otherwise be
 * recovered to the activity bar before the new id is known (#8103).
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import React, { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { typeInto } from "@/test/dirtyDismiss";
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

function conn(name: string, id = name): SavedConnection {
  return { id, name, folderId: null, config: { type: "local", config: {} } };
}
const OTHER = conn("other");

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const renameInput = () => q("inline-rename-input") as HTMLInputElement | null;
const connRow = (id: string) => q(`connection-item-${id}`);

function press(el: HTMLElement, key: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — connection rename focus (#8103)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let resolveSave: (id: string | null) => void;
  let updateConnection: Mock<(c: SavedConnection) => Promise<string | null>>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    updateConnection = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          resolveSave = resolve;
        })
    );
    useAppStore.setState({ updateConnection });
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render() {
    seedConnectionsRegion({ folders: [], connections: [conn("alpha"), OTHER] });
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

  async function renameAlphaToBeta() {
    const row = connRow("alpha");
    act(() => row.focus());
    press(row, "F2");
    typeInto("inline-rename-input", "beta");
    press(renameInput()!, "Enter");
    await flushAsync();
    expect(updateConnection).toHaveBeenCalledWith(expect.objectContaining({ name: "beta" }));
  }

  it("focus moves to the re-keyed row while the save is still pending", async () => {
    await render();
    await renameAlphaToBeta();
    // The overlay: the old id shows the new name, and keeps focus.
    await act(async () =>
      seedConnectionsRegion({ folders: [], connections: [conn("beta", "alpha"), OTHER] })
    );
    await flushAsync();
    expect(document.activeElement).toBe(connRow("alpha"));

    // The region has the new id beside the overlay's old one…
    await act(async () =>
      seedConnectionsRegion({
        folders: [],
        connections: [conn("beta", "alpha"), conn("beta"), OTHER],
      })
    );
    await flushAsync();
    // …and focus is on the re-keyed row before the save resolves.
    expect(document.activeElement).toBe(connRow("beta"));

    await act(async () =>
      seedConnectionsRegion({ folders: [], connections: [conn("beta"), OTHER] })
    );
    await flushAsync();
    await act(async () => resolveSave("beta"));
    await flushAsync();
    expect(connRow("alpha")).toBeNull();
    expect(document.activeElement).toBe(connRow("beta"));
  });

  it("focus lands on the re-keyed row when the old one went first", async () => {
    await render();
    await renameAlphaToBeta();
    // The old row is gone and the new one shows in one step: focus was lost.
    await act(async () =>
      seedConnectionsRegion({ folders: [], connections: [conn("beta"), OTHER] })
    );
    await flushAsync();
    expect(document.activeElement).toBe(connRow("beta"));
    await act(async () => resolveSave("beta"));
  });

  it("leaves focus the user moved elsewhere", async () => {
    await render();
    await renameAlphaToBeta();
    act(() => connRow("other").focus());
    await act(async () =>
      seedConnectionsRegion({ folders: [], connections: [conn("beta"), OTHER] })
    );
    await flushAsync();
    expect(document.activeElement).toBe(connRow("other"));
    await act(async () => resolveSave("beta"));
  });
});
