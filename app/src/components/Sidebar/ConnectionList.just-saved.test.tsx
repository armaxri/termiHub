/**
 * The connection just saved from the editor shows the one shared just-saved
 * mark (#8029, #7954) on its tree row, and only for a moment.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ROW_JUST_SAVED_MS } from "@/components/ui/rowState";
import { markRowSaved } from "@/store/savedRows";
import React, { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import type { SavedConnection, RemoteAgentDefinition } from "@/types/connection";

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

vi.mock("./AgentNode", () => ({
  AgentNode: ({
    agent,
    sectionRef,
  }: {
    agent: RemoteAgentDefinition;
    sectionRef?: (el: HTMLDivElement | null) => void;
  }) => React.createElement("div", { ref: sectionRef, "data-testid": `agent-node-${agent.id}` }),
}));

function makeConnection(overrides: Partial<SavedConnection> = {}): SavedConnection {
  const id = overrides.id ?? "conn-1";
  return {
    id,
    name: overrides.name ?? `Connection ${id}`,
    folderId: null,
    config: { type: "local", config: {} } as SavedConnection["config"],
    ...overrides,
  };
}

const baseSettings = {
  version: "1",
  externalConnectionFiles: [] as [],
  powerMonitoringEnabled: false,
  fileBrowserEnabled: false,
  experimentalFeaturesEnabled: false,
};

async function render(_container: HTMLElement, root: Root) {
  await act(async () => {
    root.render(
      React.createElement(TooltipProvider, {
        delayDuration: 0,
        children: React.createElement(ConnectionList),
      })
    );
  });
  await flushAsync();
}

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — the just-saved row (#8029)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  /** The wrapper that draws a tree row's states. */
  const rowOf = (id: string) =>
    container
      .querySelector(`[data-testid="connection-item-${id}"]`)!
      .closest<HTMLElement>(".connection-tree__item-row")!;
  const marked = (id: string) => rowOf(id).classList.contains("ui-row--just-saved");

  it("marks the connection the editor saved with the shared mark, then unmarks it", async () => {
    seedConnectionsRegion({
      connections: [
        makeConnection({ id: "conn-1", name: "web" }),
        makeConnection({ id: "conn-2", name: "db" }),
      ],
    });
    await render(container, root);
    expect(marked("conn-1")).toBe(false);

    act(() => markRowSaved("connections", "conn-1"));
    expect(marked("conn-1")).toBe(true);
    expect(rowOf("conn-1").getAttribute("data-just-saved")).toBe("true");
    expect(marked("conn-2")).toBe(false);
    // The mark is never a selection.
    expect(rowOf("conn-1").classList.contains("ui-row--selected")).toBe(false);

    act(() => vi.advanceTimersByTime(ROW_JUST_SAVED_MS));
    expect(marked("conn-1")).toBe(false);
    expect(rowOf("conn-1").hasAttribute("data-just-saved")).toBe(false);
  });

  it("does not mark a connection saved before the list showed", async () => {
    act(() => markRowSaved("connections", "conn-1"));
    seedConnectionsRegion({ connections: [makeConnection({ id: "conn-1", name: "web" })] });
    await render(container, root);
    expect(marked("conn-1")).toBe(false);
  });
});
