/**
 * #6461: a tree row's name is cut against the names shown beside it, at its
 * level of the tree: names sharing their start keep the word where they part
 * (`Kube…production cluster`, `Kube…staging cluster`), never only their shared
 * end (`Kubernetes…cluster`).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import { splitNameForMiddleTruncation } from "@/utils/middleTruncation";
import type { SavedConnection, ConnectionFolder, RemoteAgentDefinition } from "@/types/connection";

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

const PRODUCTION = "Kubernetes exec for the Frankfurt production cluster";
const STAGING = "Kubernetes exec for the Frankfurt staging cluster";
const ARCHIVE = "Kubernetes exec for the Frankfurt archive cluster";

function connection(id: string, name: string, folderId: string | null = null): SavedConnection {
  return { id, name, folderId, config: { type: "local", config: {} } as SavedConnection["config"] };
}

function folder(id: string, name: string, parentId: string | null = null): ConnectionFolder {
  return { id, name, parentId, isExpanded: true };
}

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — sibling-aware name cuts (#6461)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedSettings({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: false,
      fileBrowserEnabled: false,
      experimentalFeaturesEnabled: false,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(): Promise<void> {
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

  /** The tail a row's name keeps when it is cut. */
  function tail(testId: string): string | null {
    return (
      container.querySelector(`[data-testid="${testId}"] .ui-truncate__tail`)?.textContent ?? null
    );
  }

  it("keeps the parting word of root connections that share a start", async () => {
    seedConnectionsRegion({
      connections: [connection("prod", PRODUCTION), connection("stag", STAGING)],
    });
    await render();
    expect(tail("connection-item-prod")).toBe("production cluster");
    expect(tail("connection-item-stag")).toBe("staging cluster");
  });

  it("cuts a connection against its own folder's children, not other levels", async () => {
    seedConnectionsRegion({
      folders: [folder("f", "Clusters")],
      connections: [
        connection("prod", PRODUCTION, "f"),
        connection("stag", STAGING, "f"),
        // At the root: a different level, so it does not move the root row's cut.
        connection("root", ARCHIVE),
      ],
    });
    await render();
    expect(tail("connection-item-prod")).toBe("production cluster");
    expect(tail("connection-item-stag")).toBe("staging cluster");
    // Alone at the root (beside a short folder name): cut as it is alone.
    expect(tail("connection-item-root")).toBe(splitNameForMiddleTruncation(ARCHIVE).tail);
  });

  it("cuts a folder's name against the names at its level", async () => {
    seedConnectionsRegion({
      folders: [folder("fp", PRODUCTION), folder("fs", STAGING)],
      connections: [],
    });
    await render();
    expect(tail("folder-toggle-fp-label")).toBe("production cluster");
    expect(tail("folder-toggle-fs-label")).toBe("staging cluster");
  });

  it("only counts the rows a filter leaves visible", async () => {
    seedConnectionsRegion({
      connections: [connection("prod", PRODUCTION), connection("stag", STAGING)],
    });
    await render();
    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="connection-filter-input"]'
    )!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, "production");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushAsync();
    expect(container.querySelector('[data-testid="connection-item-stag"]')).toBeNull();
    // Its sibling is filtered out: nothing beside it to tell it apart from.
    expect(tail("connection-item-prod")).toBe("cluster");
  });
});
