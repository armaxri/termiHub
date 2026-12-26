/**
 * Tests for the first-run Connections empty state: a
 * brand-new user with zero connections sees a "No connections yet" card with a
 * primary "New Connection" CTA (wired to the new-connection flow) plus a
 * signpost to the experimental feature areas — and that card is absent as soon
 * as any connection or folder exists.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { IMPORT_FROM_TOOL_ANCHOR } from "@/components/Settings/settingsAnchors";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { connectionsPurpose } from "./ConnectionsEmptyState";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { DEFAULT_AGENT_SETTINGS } from "@/types/connection";
import { TooltipProvider } from "@/components/ui";
import { flushAsync } from "@/test/flushAsync";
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

/** Whether the main area shows the empty window (its first-run welcome) — #9106. */
let mockWindowEmpty = false;
vi.mock("@/store/layoutSelectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/store/layoutSelectors")>()),
  useWindowEmpty: () => mockWindowEmpty,
}));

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

async function render(root: Root) {
  await act(async () => {
    root.render(
      React.createElement(TooltipProvider, {
        delayDuration: 0,
        children: React.createElement(ConnectionList),
      })
    );
  });
  // Let the projection subscriptions settle inside act (#3860).
  await flushAsync();
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function makeAgent(): RemoteAgentDefinition {
  return {
    id: "agent-1",
    name: "Build box",
    config: { host: "10.0.0.1", port: 22, username: "user", authMethod: "password" },
    connectionState: "disconnected",
    isExpanded: false,
    agentSettings: DEFAULT_AGENT_SETTINGS,
  };
}

setupConnectionsRegion();
setupSettingsRegion();
setupAgentsRegion();

describe("ConnectionList — first-run empty state", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedSettings({ ...baseSettings });
    // The window holds a tab unless a test opens the first-run welcome.
    mockWindowEmpty = false;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders the empty-state card with a CTA when there are zero connections", async () => {
    await render(root);

    expect(container.querySelector('[data-testid="connections-empty-state"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="connections-empty-new-connection"]')
    ).not.toBeNull();
  });

  // #5954: with experimental features off or on, the card never carries
  // the workflows note — connections need no switch.
  it.each([false, true])(
    "shows no experimental note with experimental features %s",
    async (experimentalFeaturesEnabled) => {
      seedSettings({ ...baseSettings, experimentalFeaturesEnabled });
      await render(root);

      const card = container.querySelector('[data-testid="connections-empty-state"]')!;
      expect(card).not.toBeNull();
      expect(card.textContent).not.toMatch(/experimental|workflow/i);
    }
  );

  it("CTA opens the new-connection editor", async () => {
    const openConnectionEditorTab = vi.fn();
    useAppStore.setState({ openConnectionEditorTab });
    await render(root);

    const cta = container.querySelector(
      '[data-testid="connections-empty-new-connection"]'
    ) as HTMLButtonElement;
    click(cta);

    expect(openConnectionEditorTab).toHaveBeenCalledWith("new");
  });

  // #6578: the card links to the importers.
  it("links to From another tool while the window holds a tab", async () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    await render(root);

    const card = container.querySelector('[data-testid="connections-empty-state"]')!;
    expect(card.className).not.toContain("connections-empty--compact");
    expect(
      card.querySelector('[data-testid="connections-empty-new-connection"]')!.className
    ).toContain("ui-btn--primary");
    const link = card.querySelector(
      '[data-testid="connections-empty-import"]'
    ) as HTMLButtonElement;
    expect(link.textContent).toBe("Import from another tool…");
    click(link);
    expect(openSettingsTab).toHaveBeenCalledWith({
      category: "import",
      section: IMPORT_FROM_TOOL_ANCHOR,
    });
  });

  // #9106: the welcome beside the sidebar holds the one pitch and set of first steps.
  it("shows the compact line, not the card, while the window shows the welcome", async () => {
    mockWindowEmpty = true;
    await render(root);

    const empty = container.querySelector('[data-testid="connections-empty-state"]')!;
    expect(empty.className).toContain("connections-empty--compact");
    expect(empty.textContent).toBe("No saved connections. Add one with “New” above.");
    expect(empty.querySelector("button")).toBeNull();
    expect(container.querySelector('[data-testid="connections-empty-import"]')).toBeNull();
    expect(empty.textContent).not.toContain(connectionsPurpose(""));
  });

  it("does NOT render the empty state once a connection exists", async () => {
    seedConnectionsRegion({ connections: [makeConnection({ id: "conn-1", name: "web-server" })] });
    await render(root);

    expect(container.querySelector('[data-testid="connections-empty-state"]')).toBeNull();
    expect(container.querySelector('[data-testid="connection-item-conn-1"]')).not.toBeNull();
  });

  it("does NOT render the empty state when only a folder exists", async () => {
    seedConnectionsRegion({ folders: [makeFolder({ id: "folder-1" })] });
    await render(root);

    expect(container.querySelector('[data-testid="connections-empty-state"]')).toBeNull();
  });

  // / R-122 (#5702): the first-run card is one sentence + the button.
  // The experimental note moved to the Workflows view (#5954).
  it("keeps the full card to one sentence and a button, with no experimental note", async () => {
    await render(root);

    const card = container.querySelector('[data-testid="connections-empty-state"]')!;
    expect(card.querySelector(".ui-empty__description")?.textContent).toBe(connectionsPurpose(""));
    expect(card.querySelector('[data-testid="connections-empty-experimental-hint"]')).toBeNull();
    expect(card.textContent).not.toMatch(/experimental/i);
  });

  describe("when Remote agents has content", () => {
    beforeEach(() => {
      seedSettings({ ...baseSettings, experimentalFeaturesEnabled: true });
      seedAgentsRegion({ remoteAgents: [makeAgent()] });
    });

    it("collapses to one compact line that points at the header's New menu", async () => {
      await render(root);

      const empty = container.querySelector('[data-testid="connections-empty-state"]');
      expect(empty).not.toBeNull();
      expect(empty!.className).toContain("connections-empty--compact");
      // No icon badge, no card, no big button — a single inline line.
      expect(empty!.className).toContain("ui-empty--inline");
      expect(empty!.querySelector(".ui-empty__icon")).toBeNull();
      expect(empty!.querySelector(".ui-btn")).toBeNull();
      // One entry point to create from (#5848): no inline link beside
      // the header's "New ▾" menu.
      expect(empty!.querySelector('[data-testid="connections-empty-new-connection"]')).toBeNull();
      expect(empty!.querySelector("button")).toBeNull();
      expect(empty!.textContent).toBe("No saved connections. Add one with “New” above.");
      expect(
        container.querySelector('[data-testid="connection-list-new-menu"]')?.textContent
      ).toContain("New");
    });
  });

  it("keeps the full empty state when Remote agents is empty", async () => {
    seedSettings({ ...baseSettings, experimentalFeaturesEnabled: true });
    seedAgentsRegion({ remoteAgents: [] });
    await render(root);

    const empty = container.querySelector('[data-testid="connections-empty-state"]');
    expect(empty?.className).not.toContain("connections-empty--compact");
    // Every sidebar area shares one empty pattern (#6579); the full one keeps its action.
    expect(empty?.className).toContain("ui-empty--sidebar");
    expect(empty?.className).not.toContain("ui-empty--sidebar-compact");
    expect(empty?.querySelector('[data-testid="connections-empty-new-connection"]')).not.toBeNull();
  });
});
