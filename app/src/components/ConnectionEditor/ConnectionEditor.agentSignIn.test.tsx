/**
 * #10055: the remote agent editor's sign-in is the SSH connection form's
 * sign-in — the same fields, words, order and default, built from the SSH
 * type's schema the backend sends (the generated built-in types fixture).
 * Save credentials shows for key auth, so an encrypted key's passphrase can be
 * saved, and "Install on server…" sits next to Key path as it does for SSH.
 * A key made there with Generate new key… hands its passphrase over as it
 * does for SSH (#10069): Save credentials saves it, and Test uses it unasked.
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
import {
  agentsHarnessDispatched,
  setupAgentsRegion,
  seedAgentsRegion,
} from "@/test/agentsRegionTestHarness";
import { builtinSshType } from "@/test/builtinSshType";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { ConnectionEditorMeta } from "@/types/terminal";
import { TooltipProvider } from "@/components/ui";
import { typeInto } from "@/test/dirtyDismiss";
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

/** The key Generate new key… makes (a mocked backend; no file is written). */
const GENERATED_KEY = {
  privateKeyPath: "/home/u/.ssh/id_ed25519_termihub",
  publicKeyPath: "/home/u/.ssh/id_ed25519_termihub.pub",
  publicKey: "ssh-ed25519 AAAAC3Nza me@box",
  fingerprint: "SHA256:abc",
};
// A test value only, never a real secret.
const PASSPHRASE = "correct horse battery staple";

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

describe("ConnectionEditor — a remote agent keeps a generated key's passphrase (#10069)", () => {
  type AppState = ReturnType<typeof useAppStore.getState>;
  let requestPassword: ReturnType<typeof vi.fn<AppState["requestPassword"]>>;

  function calls(cmd: string) {
    return mockedInvoke.mock.calls.filter((c) => c[0] === cmd);
  }

  async function click(testId: string) {
    await act(async () => q(testId)!.click());
    await flush();
  }

  /** A new remote agent for ops@lab.example.com, signing in with SSH key. */
  async function renderNewAgent() {
    requestPassword = vi.fn<AppState["requestPassword"]>();
    useAppStore.setState({ requestPassword });
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "ssh_keygen_defaults") {
        return Promise.resolve({ path: GENERATED_KEY.privateKeyPath, comment: "me@box" });
      }
      if (cmd === "generate_ssh_key") return Promise.resolve(GENERATED_KEY);
      if (cmd === "is_ssh_key_encrypted") return Promise.resolve(true);
      return Promise.resolve(null);
    });
    await render({ connectionId: "new-remote-agent", folderId: null });
    typeInto("field-host", "lab.example.com");
    typeInto("field-username", "ops");
    await flush();
  }

  /** Generate new key… with a passphrase, then close the dialog. */
  async function generateKey() {
    await click("field-keyPath-key-path-generate");
    typeInto("generate-ssh-key-passphrase", PASSPHRASE);
    typeInto("generate-ssh-key-confirm", PASSPHRASE);
    await click("generate-ssh-key-submit");
  }

  it("says the passphrase is not saved and offers to turn Save credentials on", async () => {
    await renderNewAgent();
    await generateKey();
    expect(q("generate-ssh-key-passphrase-note")!.textContent).toContain("not saved");
    expect(q("generate-ssh-key-save-passphrase")).not.toBeNull();
  });

  it("saves the passphrase with the new agent when Save credentials is on", async () => {
    await renderNewAgent();
    await generateKey();
    // The dialog's opt-in ticks the agent's Save credentials.
    await click("generate-ssh-key-save-passphrase");
    await click("generate-ssh-key-done");
    expect((q("field-keyPath-key-path-input") as HTMLInputElement).value).toBe(
      GENERATED_KEY.privateKeyPath
    );

    await click("connection-editor-save");

    // The agent is saved with Save credentials on, and the passphrase is
    // stored under its id, as its connect reads it.
    const added = agentsHarnessDispatched().find((i) => i.kind === "agent.add");
    const agent = added?.payload as RemoteAgentDefinition | undefined;
    expect(agent?.config).toMatchObject({
      authMethod: "key",
      keyPath: GENERATED_KEY.privateKeyPath,
      savePassword: true,
    });
    // The passphrase is not written into the agent's config.
    expect(JSON.stringify(agent)).not.toContain(PASSPHRASE);
    const stored = calls("store_credential");
    expect(stored).toHaveLength(1);
    expect(stored[0][1]).toMatchObject({
      connectionId: agent!.id,
      credentialType: "key_passphrase",
      value: PASSPHRASE,
    });
  });

  it("tests the agent's SSH sign-in with the passphrase, without asking for it", async () => {
    await renderNewAgent();
    await generateKey();
    await click("generate-ssh-key-done");

    await act(async () => q("connection-editor-test")!.click());
    await flush();

    expect(requestPassword).not.toHaveBeenCalled();
    const tested = calls("test_connection");
    expect(tested).toHaveLength(1);
    const settings = (tested[0][1] as { settings: Record<string, unknown> }).settings;
    expect(settings.keyPath).toBe(GENERATED_KEY.privateKeyPath);
    expect(settings.password).toBe(PASSPHRASE);
    // Test never stores anything.
    expect(calls("store_credential")).toHaveLength(0);
  });

  it("Save and connect connects with the passphrase, without asking, when it is not saved", async () => {
    await renderNewAgent();
    await generateKey();
    await click("generate-ssh-key-done");

    await click("connection-editor-save-connect");

    expect(requestPassword).not.toHaveBeenCalled();
    // Save credentials is off: nothing is stored.
    expect(calls("store_credential")).toHaveLength(0);
    const connects = calls("connect_agent");
    expect(connects).toHaveLength(1);
    expect(JSON.stringify(connects[0][1])).toContain(PASSPHRASE);
  });
});
