/**
 * A new remote agent from a host the user already reaches over SSH (#9470):
 * the New remote agent editor opened prefilled from a saved SSH connection,
 * and its "Fill from ~/.ssh/config…" link (the SSH editor's shared import).
 * A source with a jump host says the agent connects directly. Secrets are
 * never copied; ~/.ssh/config is a fixture through the mocked backend.
 */
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { flushAsync, flushMacrotask } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { currentAgentsView } from "@/store/agentsBridge";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionEditorMeta } from "@/types/terminal";
import type {
  ConnectionTypeInfo,
  SavedConnection,
  SshConfigImportConnection,
} from "@/types/connection";
import { remoteAgentPrefillFromSsh } from "@/utils/remoteAgentFromSsh";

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

/** A saved SSH connection with a key, a password it must not copy, and a jump host. */
const BUILD_BOX: SavedConnection = {
  id: "ssh-build",
  name: "Build Box",
  folderId: null,
  config: {
    type: "ssh",
    config: {
      host: "build.example.com",
      port: 2222,
      username: "builder",
      authMethod: "key",
      keyPath: "~/.ssh/id_build",
      password: "must-not-copy",
      proxyJump: [{ host: "bastion.example.com", port: 22, username: "ops", authMethod: "agent" }],
    },
  },
};

/** One `~/.ssh/config` host, behind a jump host (fixture, never the real file). */
const CONFIG_HOST: SshConfigImportConnection = {
  name: "lab",
  host: "lab.example.com",
  port: 22,
  username: "pi",
  authMethod: "key",
  keyPath: "~/.ssh/id_lab",
  proxyJump: [{ host: "gw.example.com", port: 22, username: "pi", authMethod: "agent" }],
};

/** A minimal SSH type, for the SSH editor's own import. */
const SSH_TYPE: ConnectionTypeInfo = {
  typeId: "ssh",
  displayName: "SSH",
  icon: "ssh",
  schema: {
    groups: [
      {
        key: "connection",
        label: "Connection",
        fields: [
          { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
          { key: "username", label: "Username", fieldType: { type: "text" }, required: false },
        ],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
};

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

let container: HTMLDivElement;
let root: Root;

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      for (let j = 0; j < 6; j++) await Promise.resolve();
      await flushMacrotask();
    });
  }
}

async function render(meta: ConnectionEditorMeta) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor tabId="tab-agent-from-ssh" meta={meta} isVisible={true} />
      </TooltipProvider>
    );
  });
  await flushAsync();
  await flush();
}

function q<T extends HTMLElement = HTMLElement>(testId: string): T | null {
  return document.querySelector<T>(`[data-testid="${testId}"]`);
}

function setValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(testId: string) {
  await act(async () => {
    q(testId)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  await flush();
}

function inputValue(testId: string): string {
  return q<HTMLInputElement>(testId)!.value;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  resetRuntimeCache();
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation((cmd) => {
    if (cmd === "import_ssh_config_connections") return Promise.resolve([CONFIG_HOST]);
    return Promise.resolve(null);
  });
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    connectionTypes: [SSH_TYPE],
    credentialStoreStatus: { mode: "none", status: "unlocked" },
  });
  seedConnectionsRegion({ connections: [BUILD_BOX] });
  seedAgentsRegion({ remoteAgents: [] });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("ConnectionEditor — New remote agent from a saved SSH connection (#9470)", () => {
  it("opens with the connection's host, port, user, auth and key, unsaved", async () => {
    await render({
      connectionId: "new-remote-agent",
      folderId: null,
      prefill: remoteAgentPrefillFromSsh(BUILD_BOX),
    });
    expect(q("connection-editor-title")!.textContent).toBe("New remote agent");
    expect(inputValue("field-host")).toBe("build.example.com");
    expect(inputValue("field-port")).toBe("2222");
    expect(inputValue("field-username")).toBe("builder");
    expect(inputValue("field-keyPath-key-path-input")).toBe("~/.ssh/id_build");
    expect(useAppStore.getState().editorDirtyTabs["tab-agent-from-ssh"]).toBe(true);
  });

  it("names its source and warns that the agent skips the jump host", async () => {
    await render({
      connectionId: "new-remote-agent",
      folderId: null,
      prefill: remoteAgentPrefillFromSsh(BUILD_BOX),
    });
    expect(q("connection-editor-agent-source")!.textContent).toContain(
      "From SSH connection “Build Box”"
    );
    expect(q("connection-editor-agent-source-route")!.textContent).toContain(
      "this one connects to its host directly"
    );
  });

  it("says nothing of a route for a direct connection", async () => {
    const direct: SavedConnection = {
      ...BUILD_BOX,
      config: { type: "ssh", config: { host: "a.example.com", username: "u" } },
    };
    await render({
      connectionId: "new-remote-agent",
      folderId: null,
      prefill: remoteAgentPrefillFromSsh(direct),
    });
    expect(q("connection-editor-agent-source")).not.toBeNull();
    expect(q("connection-editor-agent-source-route")).toBeNull();
  });

  it("saves the agent as its own copy, without the connection's password", async () => {
    await render({
      connectionId: "new-remote-agent",
      folderId: null,
      prefill: remoteAgentPrefillFromSsh(BUILD_BOX),
    });
    setValue(q<HTMLInputElement>("connection-editor-name-input")!, "Build Agent");
    await flush();
    await click("connection-editor-save");

    const saved = currentAgentsView().remoteAgents.find((a) => a.name === "Build Agent");
    expect(saved).toBeDefined();
    expect(saved!.config).toMatchObject({
      host: "build.example.com",
      port: 2222,
      username: "builder",
      authMethod: "key",
      keyPath: "~/.ssh/id_build",
    });
    expect(saved!.config.password).toBeUndefined();
  });

  it("a blank New remote agent names no source", async () => {
    await render({ connectionId: "new-remote-agent", folderId: null });
    expect(q("connection-editor-agent-source")).toBeNull();
    expect(inputValue("field-host")).toBe("");
  });
});

describe("ConnectionEditor — Fill from ~/.ssh/config in the remote agent editor (#9470)", () => {
  it("offers the shared import link beside Host", async () => {
    await render({ connectionId: "new-remote-agent", folderId: null });
    const link = q("ssh-config-import-connection-open")!;
    expect(link).not.toBeNull();
    expect(q("dynamic-field-host")!.contains(link)).toBe(true);
  });

  it("fills the agent's connection from the picked host and warns about its jump host", async () => {
    await render({ connectionId: "new-remote-agent", folderId: null });
    await click("ssh-config-import-connection-open");
    await click("ssh-connection-import-host-lab");

    expect(inputValue("connection-editor-name-input")).toBe("lab");
    expect(inputValue("field-host")).toBe("lab.example.com");
    expect(inputValue("field-username")).toBe("pi");
    expect(inputValue("field-keyPath-key-path-input")).toBe("~/.ssh/id_lab");
    expect(q("connection-editor-agent-source")!.textContent).toContain(
      "From ~/.ssh/config host “lab”"
    );
    expect(q("connection-editor-agent-source-route")).not.toBeNull();
  });
});

describe("ConnectionEditor — Fill from ~/.ssh/config shows the imported values (#9470)", () => {
  it("an SSH connection's fields show the picked host, not the old values", async () => {
    await render({ connectionId: "new", folderId: null, prefill: { type: "ssh", config: {} } });
    await click("ssh-config-import-connection-open");
    await click("ssh-connection-import-host-lab");
    expect(inputValue("field-host")).toBe("lab.example.com");
    expect(inputValue("field-username")).toBe("pi");
  });
});
