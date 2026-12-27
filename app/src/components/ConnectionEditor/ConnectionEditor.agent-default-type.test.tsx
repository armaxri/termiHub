/**
 * The default session type of a new agent connection (#6353).
 *
 * An editor opened before the agent reported its own session types offered only
 * this computer's tunnelled VNC/RDP types, so it defaulted to VNC and kept it
 * once the agent's shells arrived: the nightly then found no "persistent"
 * switch. Until the user picks a type, the editor follows the agent's own first
 * type as soon as it is known, and stays clean.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import { DEFAULT_AGENT_SETTINGS } from "@/types/connection";
import type { ConnectionTypeInfo, RemoteAgentDefinition } from "@/types/connection";
import type { ConnectionEditorPrefill } from "@/types/terminal";

vi.mock("@/components/ui/Toast", async () => {
  const actual =
    await vi.importActual<typeof import("@/components/ui/Toast")>("@/components/ui/Toast");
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
const AGENT_ID = "agent-1";

const SHELL_TYPE: ConnectionTypeInfo = {
  typeId: "shell",
  displayName: "Shell",
  icon: "shell",
  schema: {
    groups: [
      {
        key: "general",
        label: "General",
        fields: [{ key: "shell", label: "Shell", fieldType: { type: "text" }, required: false }],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: true },
};

/** This computer's VNC type (the agent registry never reports it). */
const DESKTOP_VNC: ConnectionTypeInfo = {
  typeId: "vnc",
  displayName: "VNC",
  icon: "monitor",
  schema: {
    groups: [
      {
        key: "connection",
        label: "Connection",
        fields: [
          { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
          { key: "port", label: "Port", fieldType: { type: "port" }, required: false },
        ],
      },
      {
        key: "sshTunnel",
        label: "SSH Tunnel",
        fields: [
          {
            key: "useSshTunnel",
            label: "Use SSH Tunnel",
            fieldType: { type: "boolean" },
            required: false,
          },
        ],
      },
    ],
  },
  capabilities: {
    monitoring: false,
    fileBrowser: false,
    resize: true,
    persistent: false,
    terminal: false,
    graphical: true,
  },
};

/** The agent's serial type: a port and a baud rate (#9469). */
const SERIAL_TYPE: ConnectionTypeInfo = {
  typeId: "serial",
  displayName: "Serial",
  icon: "serial",
  schema: {
    groups: [
      {
        key: "general",
        label: "General",
        fields: [
          { key: "port", label: "Port", fieldType: { type: "text" }, required: true },
          {
            key: "baudRate",
            label: "Baud rate",
            fieldType: { type: "text" },
            required: false,
            default: "115200",
          },
        ],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: false, persistent: true },
};

function makeAgent(connectionTypes: ConnectionTypeInfo[]): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Jump Box",
    config: { host: "jump.example.com", port: 22, username: "user", authMethod: "password" },
    connectionState: "connected",
    isExpanded: true,
    agentSettings: DEFAULT_AGENT_SETTINGS,
    capabilities: {
      connectionTypes,
      maxSessions: 10,
      availableShells: ["bash"],
      availableSerialPorts: [],
      availableDockerImages: [],
    },
  };
}

const TAB_ID = "tab-agent-new";
let container: HTMLDivElement;
let root: Root;

function render(prefill?: ConnectionEditorPrefill) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor
          tabId={TAB_ID}
          meta={{
            connectionId: AGENT_ID,
            folderId: null,
            agentDefinitionId: "new",
            ...(prefill ? { prefill } : {}),
          }}
          isVisible={true}
        />
      </TooltipProvider>
    );
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const typeSelect = () =>
  container
    .querySelector('[data-testid="connection-editor-type-select"]')
    ?.getAttribute("data-value");
const isDirty = () => useAppStore.getState().editorDirtyTabs[TAB_ID] === true;

setupAgentsRegion();

describe("ConnectionEditor — new agent connection default type (#6353)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      credentialStoreStatus: { mode: "none", status: "unlocked" },
      connectionTypes: [DESKTOP_VNC],
    });
    mockedInvoke.mockImplementation(() => Promise.resolve(false));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("defaults to the agent's own first type when it is known at open", async () => {
    seedAgentsRegion({ remoteAgents: [makeAgent([SHELL_TYPE])] });
    render();
    await flush();
    expect(typeSelect()).toBe("shell");
    expect(container.querySelector('[data-testid="connection-editor-persistent"]')).not.toBeNull();
  });

  it("follows the agent's types that arrive after the editor opened, staying clean", async () => {
    seedAgentsRegion({ remoteAgents: [makeAgent([])] });
    render();
    await flush();

    act(() => seedAgentsRegion({ remoteAgents: [makeAgent([SHELL_TYPE])] }));
    await flush();

    expect(typeSelect()).toBe("shell");
    expect(container.querySelector('[data-testid="connection-editor-persistent"]')).not.toBeNull();
    expect(isDirty()).toBe(false);
  });

  it("keeps the type of a form the user already edited when the agent's types arrive", async () => {
    seedAgentsRegion({ remoteAgents: [makeAgent([])] });
    useAppStore.setState({ experimentalFeaturesEnabled: true } as never);
    render();
    await flush();
    // The user types into the offered VNC form before the shells arrive.
    const host = container.querySelector<HTMLInputElement>('[data-testid="field-host"]');
    expect(host).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setter?.call(host, "10.0.0.9");
      host!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();

    act(() => seedAgentsRegion({ remoteAgents: [makeAgent([SHELL_TYPE])] }));
    await flush();

    expect(typeSelect()).toBe("vnc");
  });

  it("opens on a prefilled type from the agent's registry, port filled in (#9469)", async () => {
    seedAgentsRegion({ remoteAgents: [makeAgent([SHELL_TYPE, SERIAL_TYPE])] });
    render({ type: "serial", config: { port: "/dev/ttyACM0" } });
    await flush();
    expect(typeSelect()).toBe("serial");
    const port = container.querySelector<HTMLInputElement>('[data-testid="field-port"]');
    expect(port?.value).toBe("/dev/ttyACM0");
    // The line settings keep the type's defaults, ready to change.
    const baud = container.querySelector<HTMLInputElement>('[data-testid="field-baudRate"]');
    expect(baud?.value).toBe("115200");
    expect(isDirty()).toBe(true);
  });
});
