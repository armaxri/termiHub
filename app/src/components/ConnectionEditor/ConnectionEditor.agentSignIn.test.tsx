/**
 * #10055: the remote agent editor's sign-in is the SSH connection form's
 * sign-in — the same fields, words, order and default, built from the SSH
 * type's schema the backend sends (the generated built-in types fixture).
 * Save credentials shows for key auth, so an encrypted key's passphrase can be
 * saved, and "Install on server…" sits next to Key path as it does for SSH.
 * The credential store is a mocked backend: no real keychain is touched.
 */
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { flushAsync, flushMacrotask } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { builtinSshType } from "@/test/builtinSshType";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { ConnectionEditorMeta } from "@/types/terminal";
import { TooltipProvider } from "@/components/ui";
import { ConnectionEditor } from "./ConnectionEditor";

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

/** An agent saved with the old default sign-in: a password. */
const PASSWORD_AGENT: RemoteAgentDefinition = {
  id: "agent-pw",
  name: "Old Agent",
  config: { host: "old.example.com", port: 22, username: "ops", authMethod: "password" },
  connectionState: "disconnected",
  isExpanded: false,
  agentSettings: DEFAULT_AGENT_SETTINGS,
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
        <ConnectionEditor tabId="tab-agent-sign-in" meta={meta} isVisible={true} />
      </TooltipProvider>
    );
  });
  await flushAsync();
  await flush();
}

function q(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

/** The sign-in rows shown, in order, with their labels. */
function signInRows(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="dynamic-field-"]'))
    .map((row) => {
      const key = row.dataset.testid!.replace("dynamic-field-", "");
      const label = row.querySelector("label")?.textContent?.trim() ?? "";
      return `${key}:${label}`;
    })
    .filter((row) =>
      ["host", "port", "username", "authMethod", "keyPath", "password", "savePassword"].includes(
        row.split(":")[0]
      )
    );
}

async function unmount() {
  act(() => root.unmount());
  root = createRoot(container);
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  resetRuntimeCache();
  mockedInvoke.mockReset();
  mockedInvoke.mockResolvedValue(null);
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    connectionTypes: [builtinSshType()],
    credentialStoreStatus: { mode: "os_keychain", status: "unlocked" },
  });
  seedConnectionsRegion({ connections: [] });
  seedAgentsRegion({ remoteAgents: [PASSWORD_AGENT] });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("ConnectionEditor — a remote agent signs in like an SSH connection (#10055)", () => {
  it("shows the same sign-in rows, labels and order as a new SSH connection", async () => {
    await render({ connectionId: "new", folderId: null, prefill: { type: "ssh", config: {} } });
    const ssh = signInRows();
    await unmount();
    await render({ connectionId: "new-remote-agent", folderId: null });
    const agent = signInRows();
    expect(ssh.length).toBeGreaterThan(0);
    expect(agent).toEqual(ssh);
    expect(agent.find((row) => row.startsWith("authMethod:"))).toBe("authMethod:Method");
  });

  it("starts a new agent on SSH key, with Save credentials and Install on server", async () => {
    await render({ connectionId: "new-remote-agent", folderId: null });
    expect(q("dynamic-field-keyPath")).not.toBeNull();
    expect(q("dynamic-field-password")).toBeNull();
    expect(q("field-savePassword")).not.toBeNull();
    expect(q("field-keyPath-key-path-install")).not.toBeNull();
  });

  it("keeps a stored agent's password sign-in", async () => {
    await render({ connectionId: PASSWORD_AGENT.id, folderId: null });
    expect(q("dynamic-field-password")).not.toBeNull();
    expect(q("dynamic-field-keyPath")).toBeNull();
    expect(q("field-savePassword")).not.toBeNull();
  });
});
