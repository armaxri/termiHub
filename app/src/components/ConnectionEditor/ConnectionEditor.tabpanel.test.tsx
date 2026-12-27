/**
 * The connection, agent-connection and remote-agent editors expose their
 * category nav as a real tab interface (#6598): each tab controls the content
 * panel, the panel is named by the active tab, and the editor title is a heading.
 */
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { flushAsync } from "@/test/flushAsync";
import { checkA11y } from "@/test/axe";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionEditorMeta } from "@/types/terminal";
import type {
  ConnectionTypeInfo,
  RemoteAgentDefinition,
  SavedConnection,
} from "@/types/connection";
import { DEFAULT_AGENT_SETTINGS } from "@/types/connection";

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: {
      success: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      loading: vi.fn(),
      dismiss: vi.fn(),
    },
  };
});

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const mockedInvoke = vi.mocked(invoke);

const TELNET_TYPE: ConnectionTypeInfo = {
  typeId: "telnet",
  displayName: "Telnet",
  icon: "telnet",
  schema: {
    groups: [
      {
        key: "connection",
        label: "Connection",
        fields: [
          { key: "host", label: "Host", fieldType: { type: "text" }, required: false },
          { key: "port", label: "Port", fieldType: { type: "port" }, required: false },
        ],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
};

/** The type a new connection's editor starts on. */
const LOCAL_TYPE: ConnectionTypeInfo = {
  ...TELNET_TYPE,
  typeId: "local",
  displayName: "Local",
  icon: "local",
};

const EXISTING: SavedConnection = {
  id: "Lab switch",
  name: "Lab switch",
  config: { type: "telnet", config: { host: "10.0.0.5", port: 23 } },
  folderId: null,
};

const AGENT: RemoteAgentDefinition = {
  id: "agent-1",
  name: "Lab Agent",
  config: { host: "lab.example.com", port: 22, username: "user", authMethod: "password" },
  connectionState: "connected",
  isExpanded: true,
  agentSettings: DEFAULT_AGENT_SETTINGS,
  capabilities: {
    connectionTypes: [TELNET_TYPE],
    maxSessions: 10,
    availableShells: [],
    availableSerialPorts: [],
    availableDockerImages: [],
  },
};

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

let container: HTMLDivElement;
let root: Root;

async function render(meta: ConnectionEditorMeta) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor tabId="tab-tabpanel" meta={meta} isVisible={true} />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

function tabs(): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]'));
}

function panel(): HTMLElement {
  return container.querySelector<HTMLElement>('[data-testid="connection-editor-tabpanel"]')!;
}

function activeTab(): HTMLElement {
  return tabs().find((t) => t.getAttribute("aria-selected") === "true")!;
}

/** The tab ↔ panel relation holds for every tab and for the active one. */
function expectTabPanelRelation(): void {
  const p = panel();
  expect(p.getAttribute("role")).toBe("tabpanel");
  expect(p.id).not.toBe("");
  expect(tabs().length).toBeGreaterThan(1);
  for (const tab of tabs()) {
    expect(tab.id).not.toBe("");
    expect(tab.getAttribute("aria-controls")).toBe(p.id);
  }
  const labelledBy = p.getAttribute("aria-labelledby")!;
  expect(document.getElementById(labelledBy)).toBe(activeTab());
}

function title(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-testid="connection-editor-title"]');
}

describe("ConnectionEditor — tab panel and title heading (#6598)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "load_connections_and_folders")
        return Promise.resolve({ connections: [EXISTING], folders: [] });
      return Promise.resolve(null);
    });
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [LOCAL_TYPE, TELNET_TYPE],
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    seedConnectionsRegion({ connections: [EXISTING] });
    seedAgentsRegion({ remoteAgents: [AGENT], agentDefinitions: { [AGENT.id]: [] } });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it.each([
    ["a new connection", { connectionId: "new", folderId: null }, "New connection"],
    ["an existing connection", { connectionId: EXISTING.id, folderId: null }, "Edit connection"],
    [
      "a new agent connection",
      { connectionId: AGENT.id, folderId: null, agentDefinitionId: "new" },
      "New agent connection",
    ],
    ["a remote agent", { connectionId: AGENT.id, folderId: null }, "Edit remote agent"],
  ] as [string, ConnectionEditorMeta, string][])(
    "%s: the title is an h2 and the content is the tabs' panel",
    async (_name, meta, expectedTitle) => {
      await render(meta);
      const heading = title()!;
      expect(heading.tagName).toBe("H2");
      expect(heading.textContent).toBe(expectedTitle);
      expectTabPanelRelation();
    }
  );

  it("names its tab list after the editor, not Settings (#9446)", async () => {
    await render({ connectionId: EXISTING.id, folderId: null });
    expect(container.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe(
      "Connection editor pages"
    );
  });

  it("names the panel after the newly selected tab", async () => {
    await render({ connectionId: EXISTING.id, folderId: null });
    const other = tabs().find((t) => t.getAttribute("aria-selected") !== "true")!;
    await act(async () => other.click());
    await flushAsync();
    expect(other.getAttribute("aria-selected")).toBe("true");
    expect(panel().getAttribute("aria-labelledby")).toBe(other.id);
  });

  it("gives two open editors distinct tab and panel ids", async () => {
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <ConnectionEditor tabId="a" meta={{ connectionId: "new", folderId: null }} isVisible />
          <ConnectionEditor
            tabId="b"
            meta={{ connectionId: EXISTING.id, folderId: null }}
            isVisible
          />
        </TooltipProvider>
      );
    });
    await flushAsync();
    const ids = tabs().map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("names a remote agent's tab after it and follows a rename (#8517)", async () => {
    act(() => useAppStore.getState().openConnectionEditorTab(AGENT.id));
    const tab = Object.values(useAppStore.getState().tabContent).find(
      (t) => t.connectionEditorMeta?.connectionId === AGENT.id
    )!;
    expect(tab.title).toBe("Edit: Lab Agent");
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <ConnectionEditor tabId={tab.id} meta={tab.connectionEditorMeta!} isVisible={true} />
        </TooltipProvider>
      );
    });
    await flushAsync();
    act(() => seedAgentsRegion({ remoteAgents: [{ ...AGENT, name: "Bench Agent" }] }));
    await flushAsync();
    expect(useAppStore.getState().tabContent[tab.id].title).toBe("Edit: Bench Agent");
  });

  it("has no axe violations", async () => {
    await render({ connectionId: EXISTING.id, folderId: null });
    expect(await checkA11y(container)).toHaveNoViolations();
  });
});
