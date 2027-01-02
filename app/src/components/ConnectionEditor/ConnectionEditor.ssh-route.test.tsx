/**
 * One SSH route for every type that dials TCP (#9101): SSH, RDP, VNC and
 * telnet (#9147) show the same Jump host section, an RDP/VNC/telnet hop can be
 * a saved SSH connection,
 * and a connection saved with the old one-hop "SSH tunnel" opens with its hop
 * filled in, keeping its stored password.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionTypeInfo, SavedConnection } from "@/types/connection";

const toastSuccess = vi.fn();
const toastError = vi.fn();
const toastInfo = vi.fn();

vi.mock("@/components/ui/Toast", async () => {
  const actual =
    await vi.importActual<typeof import("@/components/ui/Toast")>("@/components/ui/Toast");
  return {
    ...actual,
    toast: {
      success: (...args: unknown[]) => toastSuccess(...args),
      error: (...args: unknown[]) => toastError(...args),
      info: (...args: unknown[]) => toastInfo(...args),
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

const SSH_SCHEMA_FIELDS = [
  { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
  { key: "port", label: "Port", fieldType: { type: "port" }, required: true, default: 22 },
  { key: "username", label: "Username", fieldType: { type: "text" }, required: false },
  {
    key: "authMethod",
    label: "Method",
    fieldType: {
      type: "select",
      options: [
        { value: "key", label: "SSH Key" },
        { value: "password", label: "Password" },
      ],
    },
    required: true,
    default: "password",
  },
  {
    key: "password",
    label: "Password",
    fieldType: { type: "password" },
    required: false,
    visibleWhen: { field: "authMethod", equals: "password" },
  },
] as const;

const AUTH_GROUP = {
  key: "authentication",
  label: "Authentication",
  fields: [{ key: "username", label: "Username", fieldType: { type: "text" }, required: false }],
};

function graphicalType(typeId: string, displayName: string, port: number): ConnectionTypeInfo {
  return {
    typeId,
    displayName,
    icon: "monitor",
    schema: {
      groups: [
        {
          key: "connection",
          label: "Connection",
          fields: [
            { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
            {
              key: "port",
              label: "Port",
              fieldType: { type: "port" },
              required: true,
              default: port,
            },
          ],
        },
        AUTH_GROUP,
      ],
    },
    capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
  } as unknown as ConnectionTypeInfo;
}

const SSH_TYPE = {
  typeId: "ssh",
  displayName: "SSH",
  icon: "terminal",
  schema: {
    groups: [
      { key: "connection", label: "Connection", fields: SSH_SCHEMA_FIELDS.slice(0, 2) },
      { key: "authentication", label: "Authentication", fields: SSH_SCHEMA_FIELDS.slice(2) },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
} as unknown as ConnectionTypeInfo;

const RDP_TYPE = graphicalType("rdp", "RDP", 3389);
const VNC_TYPE = graphicalType("vnc", "VNC", 5900);
const TELNET_TYPE = graphicalType("telnet", "Telnet", 23);

const BASTION: SavedConnection = {
  id: "Servers/Bastion",
  name: "Bastion",
  config: {
    type: "ssh",
    config: { host: "bastion.corp", port: 22, username: "ops", authMethod: "key" },
  },
  folderId: null,
};

const DESK: SavedConnection = {
  id: "Desk",
  name: "Desk",
  config: { type: "rdp", config: { host: "10.0.0.7", port: 3389 } },
  folderId: null,
};

const VNC_DESK: SavedConnection = {
  id: "Lab VNC",
  name: "Lab VNC",
  config: { type: "vnc", config: { host: "127.0.0.1", port: 5901 } },
  folderId: null,
};

const CONSOLE: SavedConnection = {
  id: "Lab Console",
  name: "Lab Console",
  config: { type: "telnet", config: { host: "10.0.4.20", port: 2001 } },
  folderId: null,
};

/** An RDP connection saved with the old one-hop SSH tunnel (before #9101). */
const OLD_TUNNEL: SavedConnection = {
  id: "Old Desk",
  name: "Old Desk",
  config: {
    type: "rdp",
    config: {
      host: "127.0.0.1",
      port: 3389,
      useSshTunnel: true,
      sshHost: "gw.corp",
      sshPort: 2222,
      sshUsername: "arne",
      sshAuthMethod: "password",
    },
  },
  folderId: null,
};

let container: HTMLDivElement;
let root: Root;

function render(connectionId: string) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor
          tabId="tab-test-cred"
          meta={{ connectionId, folderId: null }}
          isVisible={true}
        />
      </TooltipProvider>
    );
  });
}

function setInput(selector: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(selector)!;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function flush() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function clickButton(testId: string) {
  const btn = container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!;
  act(() => {
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  await flush();
}

function commandCalls(cmd: string) {
  return mockedInvoke.mock.calls.filter((c) => c[0] === cmd);
}

function mockBackend(stored: { fields?: string[]; hops?: string[] } | null) {
  mockedInvoke.mockImplementation((cmd) => {
    if (cmd === "list_stored_field_secret_keys") {
      return Promise.resolve(
        stored ? { fields: stored.fields ?? [], hops: stored.hops ?? [] } : null
      );
    }
    if (cmd === "save_connection") return Promise.resolve("saved-id");
    return Promise.resolve(undefined);
  });
}

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function savedConnectionSettings(): Record<string, unknown> {
  const calls = commandCalls("save_connection");
  expect(calls).toHaveLength(1);
  return (calls[0][1] as { connection: SavedConnection }).connection.config.config;
}

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

describe("ConnectionEditor — one SSH route for SSH, RDP, VNC and telnet (#9101, #9147)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [SSH_TYPE, RDP_TYPE, VNC_TYPE, TELNET_TYPE],
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
      requestUnlock: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
    });
    seedConnectionsRegion({ connections: [BASTION, DESK, VNC_DESK, CONSOLE, OLD_TUNNEL] });
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it.each([
    ["SSH", BASTION.id],
    ["RDP", DESK.id],
    ["VNC", VNC_DESK.id],
    ["Telnet", CONSOLE.id],
  ])("%s renders the shared Jump host section, never an SSH tunnel group", async (_, id) => {
    mockBackend(null);
    render(id);
    await flush();

    const section = query("jump-host-section");
    expect(section).toBeTruthy();
    expect(section?.querySelector("h3")?.textContent).toBe("Jump host");
    // An on/off field, so a switch like every other one in the form (#10249).
    const toggle = query("jump-host-enabled");
    expect(toggle?.getAttribute("role")).toBe("switch");
    expect(toggle?.getAttribute("aria-label")).toBe("Connect through a jump host");
    expect(container.textContent).not.toContain("Use SSH tunnel");
    expect(query("field-useSshTunnel")).toBeNull();
  });

  it("keeps the SSH tunnels (port forwards) section on SSH only", async () => {
    mockBackend(null);
    render(DESK.id);
    await flush();
    expect(query("connection-port-forwarding-section")).toBeNull();
  });

  it("an RDP connection can pick a saved SSH connection as its jump host", async () => {
    mockBackend(null);
    render(DESK.id);
    await flush();

    await clickButton("jump-host-enabled");
    await clickButton("jump-host-source-saved-0");
    expect((query("jump-host-connection-0") as HTMLSelectElement | null)?.textContent).toContain(
      "Bastion"
    );
    expect(query("jump-host-target-note")?.textContent).toContain("RDP server");

    await clickButton("connection-editor-save");
    await flush();

    const hops = savedConnectionSettings().proxyJump as Record<string, unknown>[];
    expect(hops).toHaveLength(1);
    expect(hops[0].connectionId).toBe(BASTION.id);
  });

  it("a telnet connection can pick a saved SSH connection as its jump host", async () => {
    mockBackend(null);
    render(CONSOLE.id);
    await flush();

    await clickButton("jump-host-enabled");
    await clickButton("jump-host-source-saved-0");
    expect((query("jump-host-connection-0") as HTMLSelectElement | null)?.textContent).toContain(
      "Bastion"
    );
    expect(query("jump-host-target-note")?.textContent).toContain("telnet server");

    await clickButton("connection-editor-save");
    await flush();

    const saved = savedConnectionSettings();
    expect(saved.host).toBe("10.0.4.20");
    const hops = saved.proxyJump as Record<string, unknown>[];
    expect(hops).toHaveLength(1);
    expect(hops[0].connectionId).toBe(BASTION.id);
  });

  it("an old SSH tunnel opens as its jump host, with the stored password shown as saved", async () => {
    mockBackend({ fields: ["sshPassword"] });
    render(OLD_TUNNEL.id);
    await flush();

    expect((query("jump-host-enabled") as HTMLElement).getAttribute("data-state")).toBe("checked");
    expect((query("jump-host-host-0") as HTMLInputElement).value).toBe("gw.corp");
    expect((query("jump-host-port-0") as HTMLInputElement).value).toBe("2222");
    expect((query("jump-host-username-0") as HTMLInputElement).value).toBe("arne");
    expect(query("jump-host-password-0-secret-saved")).toBeTruthy();

    // Saving writes the shared chain; the old toggle is gone, and the old
    // rows stay so the stored password keeps applying to that hop.
    setInput('[data-testid="field-host"]', "127.0.0.2");
    await clickButton("connection-editor-save");
    await flush();

    const saved = savedConnectionSettings();
    expect(saved.useSshTunnel).toBeUndefined();
    expect(saved.proxyJump).toEqual([
      { host: "gw.corp", port: 2222, username: "arne", authMethod: "password" },
    ]);
    expect(saved.sshHost).toBe("gw.corp");
  });

  it("clearing the migrated hop's saved password clears the old stored secret", async () => {
    mockBackend({ fields: ["sshPassword"] });
    render(OLD_TUNNEL.id);
    await flush();

    await clickButton("jump-host-password-0-secret-clear");
    await clickButton("connection-editor-save");
    await flush();

    const clears = commandCalls("clear_field_secrets");
    expect(clears).toHaveLength(1);
    expect(clears[0][1]).toMatchObject({ fields: ["sshPassword"], hops: [] });
  });
});
