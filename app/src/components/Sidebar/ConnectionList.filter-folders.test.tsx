/**
 * Tests for the connection filter matching folder names, its match count and
 * the match highlight (#6840).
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
import type { SavedConnection, ConnectionFolder, RemoteAgentDefinition } from "@/types/connection";
import { __trustAllSavedConnectionsForTest } from "@/services/savedConnectionTrust";

// The connect flow under test, not the check of changed connections (#6065).
__trustAllSavedConnectionsForTest(true);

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

function makeFolder(overrides: Partial<ConnectionFolder> = {}): ConnectionFolder {
  return { id: "folder-1", name: "Test Folder", parentId: null, isExpanded: true, ...overrides };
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

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — filter by folder, count and highlight (#6840)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function filterInput(): HTMLInputElement {
    return container.querySelector('[data-testid="connection-filter-input"]') as HTMLInputElement;
  }

  it("a matching folder shows all of its contents, nested folders included", async () => {
    seedConnectionsRegion({
      folders: [
        makeFolder({ id: "cust-a", name: "Customer A", isExpanded: false }),
        makeFolder({ id: "prod", name: "Prod", parentId: "cust-a", isExpanded: false }),
        makeFolder({ id: "other", name: "Other", isExpanded: false }),
      ],
      connections: [
        makeConnection({ id: "web", name: "web-1", folderId: "prod" }),
        makeConnection({ id: "db", name: "db-1", folderId: "cust-a" }),
        makeConnection({ id: "elsewhere", name: "elsewhere", folderId: "other" }),
      ],
    });
    await render(container, root);
    typeInto(filterInput(), "customer a");

    for (const id of ["web", "db"]) {
      expect(container.querySelector(`[data-testid="connection-item-${id}"]`)).not.toBeNull();
    }
    expect(container.querySelector('[data-testid="folder-toggle-prod"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="connection-item-elsewhere"]')).toBeNull();
    expect(container.querySelector('[data-testid="folder-toggle-other"]')).toBeNull();
    expect(container.querySelector('[data-testid="connections-filter-empty"]')).toBeNull();
  });

  it("an empty matching folder is a match, not 'No connections match'", async () => {
    seedConnectionsRegion({ folders: [makeFolder({ id: "fra", name: "Frankfurt" })] });
    await render(container, root);
    typeInto(filterInput(), "frank");

    expect(container.querySelector('[data-testid="folder-toggle-fra"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="connections-filter-empty"]')).toBeNull();
  });

  it("announces the match count politely, and only while filtering", async () => {
    seedConnectionsRegion({
      folders: [makeFolder({ id: "prod", name: "Prod" })],
      connections: [
        makeConnection({ id: "c1", name: "prod-web", folderId: "prod" }),
        makeConnection({ id: "c2", name: "prod-db" }),
        makeConnection({ id: "c3", name: "staging" }),
      ],
    });
    await render(container, root);
    const count = container.querySelector('[data-testid="connection-filter-count"]')!;
    expect(count.getAttribute("role")).toBe("status");
    expect(count.getAttribute("aria-live")).toBe("polite");
    expect(count.textContent).toBe("");

    // The folder and the two connections whose names contain "prod".
    typeInto(filterInput(), "prod");
    expect(count.textContent).toBe("3 matches");

    typeInto(filterInput(), "staging");
    expect(count.textContent).toBe("1 match");

    // At zero the no-results block says it; the count gives way (#8175).
    typeInto(filterInput(), "zzz");
    expect(count.textContent).toBe("");

    typeInto(filterInput(), "");
    expect(count.textContent).toBe("");
  });

  it("a host match shows the host under the name with the match marked", async () => {
    seedConnectionsRegion({
      connections: [
        makeConnection({
          id: "c1",
          name: "Build box",
          config: { type: "ssh", config: { host: "build.example.com" } },
        } as Partial<SavedConnection>),
      ],
    });
    await render(container, root);
    expect(container.querySelector('[data-testid="connection-host-match-c1"]')).toBeNull();

    typeInto(filterInput(), "example");
    const subline = container.querySelector('[data-testid="connection-host-match-c1"]')!;
    expect(subline.textContent).toBe("build.example.com");
    expect(subline.querySelector("mark")?.textContent).toBe("example");
  });

  it("a description match marks the matched part of the description", async () => {
    seedConnectionsRegion({
      connections: [makeConnection({ id: "c1", name: "Box", description: "Shop front" })],
    });
    await render(container, root);
    typeInto(filterInput(), "front");
    const description = container.querySelector('[data-testid="connection-description-c1"]')!;
    expect(description.textContent).toBe("Shop front");
    expect(description.querySelector("mark")?.textContent).toBe("front");
  });

  describe("name highlight", () => {
    const highlights = new Map<string, { ranges: Range[] }>();

    beforeEach(() => {
      highlights.clear();
      vi.stubGlobal(
        "Highlight",
        class {
          ranges: Range[];
          constructor(...ranges: Range[]) {
            this.ranges = ranges;
          }
        }
      );
      vi.stubGlobal("CSS", { highlights });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    function highlighted(): string[] {
      return (highlights.get("tree-filter-match")?.ranges ?? []).map((r) => r.toString());
    }

    it("paints the matched part of a cut name without adding elements to it", async () => {
      const name = "Production database replica in the Frankfurt datacenter";
      seedConnectionsRegion({ connections: [makeConnection({ id: "c1", name })] });
      await render(container, root);
      typeInto(filterInput(), "frankfurt");

      expect(highlighted().join("")).toBe("Frankfurt");
      const label = container.querySelector('[data-testid="connection-item-c1"] .ui-truncate')!;
      // The middle cut's head stays one text node: the cut measures it.
      const head = label.querySelector(".ui-truncate__head");
      if (head) expect(head.childNodes.length).toBe(1);
      expect(label.querySelector("mark")).toBeNull();
      expect(label.textContent).toBe(name);
    });

    it("paints a matching folder's name and clears when the filter does", async () => {
      seedConnectionsRegion({ folders: [makeFolder({ id: "fra", name: "Frankfurt DC" })] });
      await render(container, root);
      typeInto(filterInput(), "furt");
      expect(highlighted()).toEqual(["furt"]);

      typeInto(filterInput(), "");
      expect(highlights.has("tree-filter-match")).toBe(false);
    });
  });
});
