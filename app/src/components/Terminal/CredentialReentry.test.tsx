/**
 * Inline credential re-entry on the terminal auth-failure overlays (#3089).
 *
 * A tab whose credentials the server rejected lands in the terminal, non-
 * retryable `authFailed` state. Instead of only "Try Again" (which
 * re-sends the same rejected credential), the overlay lets the user enter a
 * new password / key passphrase / key file and reconnect from the tab, with
 * the familiar "Save" box deciding whether the secret goes to the credential
 * store. The host-key prompt raised by the retry's handshake is the existing
 * global trust dialog.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SshHostKeyPromptPayload } from "@/types/sshHostKey";
import type { ConnectionConfig } from "@/types/terminal";

const storeCredentialMock = vi.fn().mockResolvedValue(undefined);
const decisionMock = vi.fn().mockResolvedValue(true);
let emitHostKeyPrompt: ((p: SshHostKeyPromptPayload) => void) | undefined;

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  storeCredential: (...args: unknown[]) => storeCredentialMock(...args),
  sshHostKeyDecision: (id: string, accept: boolean, remember: boolean) =>
    decisionMock(id, accept, remember),
  validateSshKey: () => Promise.resolve(null),
  getHomeDir: () => Promise.resolve("/home/u"),
  localListDir: () => Promise.resolve([]),
}));

vi.mock("@/services/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/events")>()),
  onSshHostKeyPrompt: (cb: (p: SshHostKeyPromptPayload) => void) => {
    emitHostKeyPrompt = cb;
    return Promise.resolve(() => {});
  },
}));

vi.mock("@/utils/ensureCredentialStoreUnlocked", () => ({
  ensureCredentialStoreUnlocked: () => Promise.resolve(true),
}));

import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import {
  authFailed,
  connected,
  connecting,
  flushSessionRegion,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import { TerminalDisconnectOverlay } from "./TerminalDisconnectOverlay";
import { TerminalConnectionOverlay } from "./TerminalConnectionOverlay";
import { SshHostKeyPrompt } from "@/components/SshHostKeyPrompt/SshHostKeyPrompt";
import { credentialReentryTarget } from "@/utils/credentialReentry";

const harness = installSessionLifecycleHarness();

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function click(testId: string) {
  const el = q(testId);
  if (!el) throw new Error(`missing ${testId}`);
  act(() => el.click());
}

function typeInto(testId: string, value: string) {
  const el = q(testId) as HTMLInputElement | null;
  if (!el) throw new Error(`missing ${testId}`);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

function sshTab(
  settings: Record<string, unknown>,
  opts: { connectionId?: string; agent?: boolean } = {}
): string {
  const config: ConnectionConfig = opts.agent
    ? ({
        type: "remote-session",
        config: { agentId: "agent-1", sessionType: "ssh", ...settings },
      } as ConnectionConfig)
    : ({ type: "ssh", config: settings } as ConnectionConfig);
  return useAppStore.getState().addTab("Server", opts.agent ? "remote-session" : "ssh", config, {
    connectionId: opts.connectionId,
  });
}

function tabSettings(tabId: string): Record<string, unknown> {
  return useAppStore.getState().tabContent[tabId].config.config as Record<string, unknown>;
}

async function renderAuthFailedOverlay(tabId: string) {
  harness.transport.setSession(tabId, authFailed());
  act(() => {
    root.render(withTooltip(<TerminalDisconnectOverlay tabId={tabId} />));
  });
  await flushSessionRegion();
}

const PASSWORD = { host: "srv", username: "alice", authMethod: "password", savePassword: true };
const KEY = {
  host: "srv",
  username: "alice",
  authMethod: "key",
  keyPath: "/home/u/.ssh/id_old",
  savePassword: false,
};

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({
    credentialStoreStatus: { mode: "master_password", status: "unlocked" },
  });
  storeCredentialMock.mockClear();
  decisionMock.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("credentialReentryTarget", () => {
  it("covers password and key auth, direct and agent-hosted", () => {
    expect(
      credentialReentryTarget({ type: "ssh", config: PASSWORD } as ConnectionConfig, "c1")
    ).toMatchObject({
      authMethod: "password",
      agentHosted: false,
      credentialId: "c1",
      saveDefault: true,
    });
    expect(
      credentialReentryTarget({ type: "ssh", config: KEY } as ConnectionConfig, "c1")
    ).toMatchObject({ authMethod: "key", keyPath: "/home/u/.ssh/id_old", saveDefault: false });
    // Agent-hosted: no desktop credential-store key, so no Save.
    expect(
      credentialReentryTarget(
        {
          type: "remote-session",
          config: { agentId: "a", sessionType: "ssh", ...PASSWORD },
        } as ConnectionConfig,
        undefined
      )
    ).toMatchObject({ authMethod: "password", agentHosted: true, credentialId: null });
  });

  it("offers nothing for auth without a re-enterable secret", () => {
    const agentAuth = { type: "ssh", config: { host: "srv", authMethod: "agent" } };
    expect(credentialReentryTarget(agentAuth as ConnectionConfig, "c1")).toBeNull();
    expect(credentialReentryTarget({ type: "local", config: {} } as ConnectionConfig)).toBeNull();
  });

  it("never saves over a shared named credential", () => {
    const shared = { type: "ssh", config: { ...PASSWORD, credentialRef: "named-1" } };
    expect(credentialReentryTarget(shared as ConnectionConfig, "c1")?.credentialId).toBeNull();
  });
});

describe("authFailed overlay — credential re-entry", () => {
  it("offers password re-entry and retries with the new password", async () => {
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    await renderAuthFailedOverlay(tabId);

    expect(container.textContent).toContain("Authentication failed");
    click("terminal-credential-reentry-open-btn");
    expect(q("terminal-credential-reentry-form")).not.toBeNull();
    // Password auth: no key-file field.
    expect(q("terminal-credential-reentry-key-path-input")).toBeNull();

    typeInto("terminal-credential-reentry-secret", "n3w-pw");
    click("terminal-credential-reentry-submit");
    await flush();

    expect(tabSettings(tabId).password).toBe("n3w-pw");
    const state = useAppStore.getState();
    expect(state.terminalRetryCounters[tabId]).toBe(1);
    // A fresh create with the new credential — never a reattach.
    expect(state.terminalForceFreshReconnect[tabId]).toBe(true);
  });

  it("offers key-file selection plus passphrase for key auth", async () => {
    const tabId = sshTab(KEY, { connectionId: "conn-1" });
    await renderAuthFailedOverlay(tabId);
    click("terminal-credential-reentry-open-btn");

    const keyInput = q("terminal-credential-reentry-key-path-input") as HTMLInputElement;
    expect(keyInput.value).toBe("/home/u/.ssh/id_old");
    // A local key: the ~/.ssh picker with its Browse button.
    expect(q("terminal-credential-reentry-key-path-browse")).not.toBeNull();

    typeInto("terminal-credential-reentry-key-path-input", "/home/u/.ssh/id_new");
    typeInto("terminal-credential-reentry-secret", "phrase");
    click("terminal-credential-reentry-submit");
    await flush();

    expect(tabSettings(tabId).keyPath).toBe("/home/u/.ssh/id_new");
    expect(tabSettings(tabId).password).toBe("phrase");
    expect(useAppStore.getState().terminalRetryCounters[tabId]).toBe(1);
  });

  it("saves under the connection key only once the reconnect succeeds (#5156)", async () => {
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    await renderAuthFailedOverlay(tabId);
    click("terminal-credential-reentry-open-btn");

    // Defaults to the connection's savePassword (true here).
    expect(q("terminal-credential-reentry-save-checkbox")?.getAttribute("data-state")).toBe(
      "checked"
    );
    typeInto("terminal-credential-reentry-secret", "n3w-pw");
    click("terminal-credential-reentry-submit");
    await flush();
    // Not proven yet: the saved secret is untouched while the reconnect runs.
    expect(storeCredentialMock).not.toHaveBeenCalled();

    harness.transport.setSession(tabId, connecting());
    await flushSessionRegion();
    expect(storeCredentialMock).not.toHaveBeenCalled();
    harness.transport.setSession(tabId, connected());
    await flushSessionRegion();
    await flush();
    expect(storeCredentialMock).toHaveBeenCalledWith("conn-1", "password", "n3w-pw", null);
  });

  it("reports a save that fails after the reconnect succeeds, with why (#5156, #6964)", async () => {
    const { toast } = await import("@/components/ui");
    const errorToast = vi.spyOn(toast, "failure").mockReturnValue("err");
    storeCredentialMock.mockRejectedValueOnce(new Error("keychain locked"));
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    await renderAuthFailedOverlay(tabId);
    click("terminal-credential-reentry-open-btn");
    typeInto("terminal-credential-reentry-secret", "n3w-pw");
    click("terminal-credential-reentry-submit");
    await flush();
    expect(errorToast).not.toHaveBeenCalled();

    harness.transport.setSession(tabId, connected());
    await flushSessionRegion();
    await flush();
    expect(errorToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Couldn't save the credential — it is used for this connection attempt only",
        reason: new Error("keychain locked"),
        action: expect.objectContaining({ label: "Open Passwords settings" }),
      })
    );
    errorToast.mockRestore();
  });

  it("never saves a re-entered secret the server rejects again (#5156)", async () => {
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    await renderAuthFailedOverlay(tabId);
    click("terminal-credential-reentry-open-btn");
    typeInto("terminal-credential-reentry-secret", "typo-pw");
    click("terminal-credential-reentry-submit");
    await flush();

    harness.transport.setSession(tabId, connecting());
    await flushSessionRegion();
    harness.transport.setSession(tabId, authFailed());
    await flushSessionRegion();
    await flush();
    expect(storeCredentialMock).not.toHaveBeenCalled();
  });

  it("stores a key passphrase as key_passphrase", async () => {
    const tabId = sshTab(KEY, { connectionId: "conn-1" });
    await renderAuthFailedOverlay(tabId);
    click("terminal-credential-reentry-open-btn");

    // savePassword false → unchecked by default; the user ticks it.
    expect(q("terminal-credential-reentry-save-checkbox")?.getAttribute("data-state")).toBe(
      "unchecked"
    );
    click("terminal-credential-reentry-save-checkbox");
    typeInto("terminal-credential-reentry-secret", "phrase");
    click("terminal-credential-reentry-submit");
    await flush();
    expect(storeCredentialMock).not.toHaveBeenCalled();

    harness.transport.setSession(tabId, connected());
    await flushSessionRegion();
    await flush();
    expect(storeCredentialMock).toHaveBeenCalledWith("conn-1", "key_passphrase", "phrase", null);
  });

  it("uses the credential for this attempt only when Save is unticked", async () => {
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    await renderAuthFailedOverlay(tabId);
    click("terminal-credential-reentry-open-btn");

    click("terminal-credential-reentry-save-checkbox");
    expect(q("terminal-credential-reentry-save-checkbox")?.getAttribute("data-state")).toBe(
      "unchecked"
    );
    typeInto("terminal-credential-reentry-secret", "once");
    click("terminal-credential-reentry-submit");
    await flush();

    harness.transport.setSession(tabId, connected());
    await flushSessionRegion();
    await flush();
    expect(storeCredentialMock).not.toHaveBeenCalled();
    expect(tabSettings(tabId).password).toBe("once");
    expect(useAppStore.getState().terminalRetryCounters[tabId]).toBe(1);
  });

  it("cancel closes the form and leaves the tab in authFailed", async () => {
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    await renderAuthFailedOverlay(tabId);
    click("terminal-credential-reentry-open-btn");
    typeInto("terminal-credential-reentry-secret", "typed");

    click("terminal-credential-reentry-cancel");

    expect(q("terminal-credential-reentry-form")).toBeNull();
    expect(q("terminal-credential-reentry-open-btn")).not.toBeNull();
    expect(container.textContent).toContain("Authentication failed");
    const state = useAppStore.getState();
    expect(state.terminalRetryCounters[tabId]).toBeUndefined();
    expect(tabSettings(tabId).password).toBeUndefined();
    expect(storeCredentialMock).not.toHaveBeenCalled();
  });

  it("agent-hosted: offers re-entry without a Save box or a local key picker", async () => {
    const tabId = sshTab(KEY, { agent: true });
    await renderAuthFailedOverlay(tabId);
    click("terminal-credential-reentry-open-btn");

    expect(q("terminal-credential-reentry-save-checkbox")).toBeNull();
    // The key lives on the agent host: a plain path field, no ~/.ssh picker.
    expect(q("terminal-credential-reentry-key-path-input")).not.toBeNull();
    expect(q("terminal-credential-reentry-key-path-browse")).toBeNull();

    typeInto("terminal-credential-reentry-secret", "phrase");
    click("terminal-credential-reentry-submit");
    await flush();

    expect(tabSettings(tabId).password).toBe("phrase");
    expect(tabSettings(tabId).agentId).toBe("agent-1");
    expect(storeCredentialMock).not.toHaveBeenCalled();
    expect(useAppStore.getState().terminalRetryCounters[tabId]).toBe(1);
  });

  it("storage off: the shared row's Turn on saving line, never a hidden row (#9016)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "none", status: "unavailable", storageChosen: true },
    });
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    await renderAuthFailedOverlay(tabId);
    click("terminal-credential-reentry-open-btn");

    expect(q("terminal-credential-reentry-save-checkbox")).toBeNull();
    const line = q("terminal-credential-reentry-storage-off");
    expect(line?.className).toBe("password-prompt__storage-off");
    expect(line?.textContent).toContain("Passwords aren't saved.");
    expect(q("terminal-credential-reentry-enable-storage")?.textContent).toBe("Turn on saving…");

    typeInto("terminal-credential-reentry-secret", "n3w-pw");
    click("terminal-credential-reentry-submit");
    await flush();
    harness.transport.setSession(tabId, connected());
    await flushSessionRegion();
    await flush();
    expect(storeCredentialMock).not.toHaveBeenCalled();
  });

  it("a saved connection's box reads Replace saved password, with the prompt's hint", async () => {
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    await renderAuthFailedOverlay(tabId);
    click("terminal-credential-reentry-open-btn");
    expect(q("terminal-credential-reentry-save-label")?.textContent).toBe("Replace saved password");
    // The connect prompt's words, from the same source (#10245).
    expect(q("terminal-credential-reentry-save-hint")?.textContent).toBe(
      "Replaced once this password connects."
    );
  });

  it("a saved key passphrase's box reads as the connect prompt's (#10245)", async () => {
    const tabId = sshTab({ ...KEY, savePassword: true }, { connectionId: "conn-1" });
    await renderAuthFailedOverlay(tabId);
    click("terminal-credential-reentry-open-btn");
    expect(q("terminal-credential-reentry-save-label")?.textContent).toBe(
      "Replace saved passphrase"
    );
    expect(q("terminal-credential-reentry-save-hint")?.textContent).toBe(
      "Replaced once this passphrase connects."
    );
    expect(q("terminal-credential-reentry-form")?.textContent).not.toMatch(/kept/i);
  });

  it("does not offer re-entry for a plain (non-auth) failure", async () => {
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    harness.transport.setSession(tabId, {
      status: "failed",
      reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
      endReason: "error",
      error: "boom",
    });
    act(() => {
      root.render(withTooltip(<TerminalDisconnectOverlay tabId={tabId} />));
    });
    await flushSessionRegion();
    expect(q("terminal-credential-reentry-open-btn")).toBeNull();
  });

  it("surfaces the host-key trust prompt raised by the retry's handshake", async () => {
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    harness.transport.setSession(tabId, authFailed());
    act(() => {
      root.render(
        withTooltip(
          <>
            <TerminalDisconnectOverlay tabId={tabId} />
            <SshHostKeyPrompt />
          </>
        )
      );
    });
    await flushSessionRegion();

    click("terminal-credential-reentry-open-btn");
    typeInto("terminal-credential-reentry-secret", "n3w-pw");
    click("terminal-credential-reentry-submit");
    await flush();

    // The retried SSH handshake meets a changed host key: the existing trust
    // prompt appears (not a generic error), and accepting it answers the
    // blocked handshake through the trust-store path.
    act(() =>
      emitHostKeyPrompt?.({
        prompt_id: "hk-1",
        host: "srv",
        port: 22,
        key_type: "ssh-ed25519",
        fingerprint: "SHA256:NEW",
        changed: true,
        previous_keys: [{ key_type: "ssh-ed25519", fingerprint: "SHA256:OLD" }],
        owner: null,
      })
    );
    expect(q("ssh-hostkey-mitm-warning")).not.toBeNull();
    click("ssh-hostkey-accept-remember");
    expect(decisionMock).toHaveBeenCalledWith("hk-1", true, true);
  });
});

describe("connection-failed overlay — credential re-entry", () => {
  it("offers re-entry when the spawn failed with an auth rejection", async () => {
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    harness.transport.setSession(tabId, authFailed());
    useAppStore.getState().setTerminalSpawnError(tabId, "Authentication failed", "auth");
    act(() => {
      root.render(
        withTooltip(
          <TerminalConnectionOverlay tabId={tabId} panelId="p" tabTitle="Server" isVisible />
        )
      );
    });
    await flushSessionRegion();

    click("terminal-credential-reentry-open-btn");
    typeInto("terminal-credential-reentry-secret", "n3w-pw");
    click("terminal-credential-reentry-submit");
    await flush();

    expect(tabSettings(tabId).password).toBe("n3w-pw");
    expect(useAppStore.getState().terminalRetryCounters[tabId]).toBe(1);
  });

  it("does not offer re-entry for a non-auth spawn failure", async () => {
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    useAppStore.getState().setTerminalSpawnError(tabId, "Connection timed out", "timeout");
    act(() => {
      root.render(
        withTooltip(
          <TerminalConnectionOverlay tabId={tabId} panelId="p" tabTitle="Server" isVisible />
        )
      );
    });
    await flushSessionRegion();
    expect(q("terminal-credential-reentry-open-btn")).toBeNull();
  });
});

// #6485: after a rejected sign-in the fix is new credentials, so "Update
// credentials" is the focused primary action, Retry is secondary, and the
// reason is said once with the server's words behind "Details".
describe("rejected sign-in — re-entry is the primary action (#6485)", () => {
  function telnetTab(): string {
    const config = { type: "telnet", config: { host: "srv", port: 23 } } as ConnectionConfig;
    return useAppStore.getState().addTab("Server", "telnet", config);
  }

  function renderConnectFailure(tabId: string, sessionType: string, raw: string) {
    useAppStore.getState().setTerminalSpawnError(tabId, raw, "auth");
    act(() => {
      root.render(
        withTooltip(
          <TerminalConnectionOverlay
            tabId={tabId}
            panelId="p"
            tabTitle="Server"
            sessionType={sessionType}
            isVisible
          />
        )
      );
    });
  }

  const overlay = () => q("terminal-connection-overlay") as HTMLElement;
  const hints = () => overlay().querySelectorAll(".terminal-connection-overlay__hint-text");

  it("connect failure: Update credentials is focused and primary, Retry secondary", async () => {
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    renderConnectFailure(tabId, "ssh", "Permission denied (password).");
    await flushSessionRegion();
    const reentry = q("terminal-credential-reentry-open-btn");
    expect(reentry?.className).toContain("ui-btn--primary");
    expect(document.activeElement).toBe(reentry);
    expect(q("terminal-connection-retry-btn")?.className).toContain("ui-btn--secondary");
  });

  it("connect failure: the reason is said once, the server's words behind Details", async () => {
    const tabId = sshTab(KEY, { connectionId: "conn-1" });
    renderConnectFailure(tabId, "ssh", "Permission denied (publickey).");
    await flushSessionRegion();
    expect(overlay().querySelector(".ui-connect-progress__error")).toBeNull();
    expect(hints()).toHaveLength(1);
    // A rejected key names its likely cause (#7075).
    expect(hints()[0].textContent).toBe(
      "The server did not accept the key. Check that its public key is in the server's ~/.ssh/authorized_keys for this user."
    );
    const details = q("terminal-connection-error-details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain("Permission denied (publickey).");
  });

  it("connect failure: Retry stays primary when there is nothing to re-enter", async () => {
    const tabId = sshTab({ host: "srv", username: "alice", authMethod: "agent" });
    renderConnectFailure(tabId, "ssh", "Permission denied (publickey).");
    await flushSessionRegion();
    expect(q("terminal-credential-reentry-open-btn")).toBeNull();
    expect(q("terminal-connection-retry-btn")?.className).toContain("ui-btn--primary");
    expect(document.activeElement).toBe(q("terminal-connection-retry-btn"));
  });

  it("Telnet: the hint asks for the user name and password, never a key", async () => {
    const tabId = telnetTab();
    renderConnectFailure(tabId, "telnet", "Login incorrect");
    await flushSessionRegion();
    expect(hints()).toHaveLength(1);
    expect(hints()[0].textContent).toBe(
      "The server rejected the sign-in. Check the user name and password."
    );
    expect(overlay().textContent).not.toMatch(/\bkey\b/i);
  });

  it("disconnect overlay: Update credentials is focused and primary, reason once", async () => {
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    harness.transport.setSession(tabId, authFailed("Permission denied (password)."));
    act(() => {
      root.render(withTooltip(<TerminalDisconnectOverlay tabId={tabId} isActive />));
    });
    await flushSessionRegion();
    const reentry = q("terminal-credential-reentry-open-btn");
    expect(reentry?.className).toContain("ui-btn--primary");
    expect(document.activeElement).toBe(reentry);
    expect(q("terminal-disconnect-reconnect-btn")?.className).toContain("ui-btn--secondary");
    // The reason once, as the connect screen says it (#8496): no error box.
    expect(document.querySelector(".terminal-disconnect-overlay__error-box")).toBeNull();
    expect(document.body.textContent).toContain(
      "The server rejected the sign-in. Check the user name and password."
    );
    const details = q("terminal-connection-error-details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain("Permission denied (password).");
  });

  it("disconnect overlay: Retry stays primary when there is nothing to re-enter", async () => {
    const tabId = sshTab({ host: "srv", username: "alice", authMethod: "agent" });
    harness.transport.setSession(tabId, authFailed());
    act(() => {
      root.render(withTooltip(<TerminalDisconnectOverlay tabId={tabId} isActive />));
    });
    await flushSessionRegion();
    expect(q("terminal-credential-reentry-open-btn")).toBeNull();
    expect(q("terminal-disconnect-reconnect-btn")?.className).toContain("ui-btn--primary");
  });
});

// #8465: a rejected sign-in names itself like every other cause, and lays out
// its actions in the one shared row, led by "Update credentials".
describe("rejected sign-in — own heading, one action row (#8465)", () => {
  function renderConnectFailure(tabId: string, raw: string) {
    useAppStore.getState().setTerminalSpawnError(tabId, raw, "auth");
    act(() => {
      root.render(
        withTooltip(
          <TerminalConnectionOverlay
            tabId={tabId}
            panelId="p"
            tabTitle="Server"
            sessionType="ssh"
            connectionId="conn-1"
            isVisible
          />
        )
      );
    });
  }

  const overlay = () => q("terminal-connection-overlay") as HTMLElement;
  const heading = () => overlay().querySelector(".ui-content-overlay__heading")?.textContent;
  const actionIds = () =>
    Array.from(overlay().querySelectorAll(".ui-content-overlay__actions button")).map((el) =>
      el.getAttribute("data-testid")
    );

  it("heads a rejected password 'Sign-in rejected'", async () => {
    renderConnectFailure(sshTab(PASSWORD, { connectionId: "conn-1" }), "Permission denied.");
    await flushSessionRegion();
    expect(heading()).toBe("Sign-in rejected");
    expect(overlay().textContent).not.toContain("Connection failed");
  });

  it("heads a refused key 'Key not accepted'", async () => {
    renderConnectFailure(sshTab(KEY, { connectionId: "conn-1" }), "Permission denied (publickey).");
    await flushSessionRegion();
    expect(heading()).toBe("Key not accepted");
  });

  it("leads the shared action row with Update credentials, Details above it", async () => {
    renderConnectFailure(sshTab(PASSWORD, { connectionId: "conn-1" }), "Permission denied.");
    await flushSessionRegion();
    const ids = actionIds();
    expect(ids[0]).toBe("terminal-credential-reentry-open-btn");
    expect(ids).toContain("terminal-connection-retry-btn");
    expect(ids[ids.length - 1]).toBe("terminal-connection-cancel-btn");
    const row = overlay().querySelector(".ui-content-overlay__actions");
    expect(row?.contains(q("terminal-connection-error-details"))).toBe(false);
  });

  it("shows one retry while the form is open: its Reconnect; Close tab stays", async () => {
    renderConnectFailure(sshTab(PASSWORD, { connectionId: "conn-1" }), "Permission denied.");
    await flushSessionRegion();
    click("terminal-credential-reentry-open-btn");
    const row = overlay().querySelector(".ui-content-overlay__actions");
    expect(row?.contains(q("terminal-credential-reentry-form"))).toBe(false);
    expect(q("terminal-connection-retry-btn")).toBeNull();
    expect(q("terminal-credential-reentry-submit")).not.toBeNull();
    expect(q("terminal-connection-cancel-btn")).not.toBeNull();
    click("terminal-credential-reentry-cancel");
    expect(actionIds()[0]).toBe("terminal-credential-reentry-open-btn");
    expect(q("terminal-connection-retry-btn")).not.toBeNull();
  });
});

describe("auth-failed strip — one action row like every session-end strip (#7934)", () => {
  async function renderStrip(tabId: string) {
    harness.transport.setSession(tabId, authFailed("Permission denied (password)."));
    act(() => {
      root.render(withTooltip(<TerminalDisconnectOverlay tabId={tabId} isActive />));
    });
    await flushSessionRegion();
  }

  const actionRow = () =>
    q("terminal-disconnect-overlay")?.querySelector<HTMLElement>(".ui-pane-notice__actions");
  const actionIds = () =>
    Array.from(actionRow()?.children ?? []).map((el) => el.getAttribute("data-testid"));

  it("puts Update credentials beside Retry in the action row, primary first", async () => {
    await renderStrip(sshTab(PASSWORD, { connectionId: "conn-1" }));
    // Edit connection follows, as on the connect screen (#8496).
    expect(actionIds()).toEqual([
      "terminal-credential-reentry-open-btn",
      "terminal-disconnect-reconnect-btn",
      "terminal-disconnect-edit-btn",
    ]);
    // The hint and Details stay in the body, out of the action row.
    const body = q("terminal-disconnect-overlay")?.querySelector(".ui-pane-notice__body");
    const details = q("terminal-connection-error-details");
    expect(details && body?.contains(details)).toBe(true);
    expect(actionRow()?.contains(details)).toBe(false);
    expect(actionRow()?.textContent).not.toContain("rejected the sign-in");
  });

  it("opens the form in the body and drops the button from the row", async () => {
    await renderStrip(sshTab(PASSWORD, { connectionId: "conn-1" }));
    click("terminal-credential-reentry-open-btn");
    const form = q("terminal-credential-reentry-form");
    expect(form?.parentElement).toBe(
      q("terminal-disconnect-overlay")?.querySelector(".ui-pane-notice__body")
    );
    // The form's Reconnect is the one retry (#8465); Edit connection stays.
    expect(actionIds()).toEqual(["terminal-disconnect-edit-btn"]);
    click("terminal-credential-reentry-cancel");
    expect(actionIds()[0]).toBe("terminal-credential-reentry-open-btn");
  });

  it("starts from the button again after the strip leaves and returns", async () => {
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    await renderStrip(tabId);
    click("terminal-credential-reentry-open-btn");
    expect(q("terminal-credential-reentry-form")).not.toBeNull();
    harness.transport.setSession(tabId, connecting());
    await flushSessionRegion();
    harness.transport.setSession(tabId, authFailed());
    await flushSessionRegion();
    expect(q("terminal-credential-reentry-form")).toBeNull();
    expect(actionIds()[0]).toBe("terminal-credential-reentry-open-btn");
  });
});

describe("credential re-entry first-use storage chooser (#5187)", () => {
  beforeEach(() => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "none", status: "unavailable", storageChosen: false },
    });
  });

  async function openForm(): Promise<string> {
    const tabId = sshTab(PASSWORD, { connectionId: "conn-1" });
    await renderAuthFailedOverlay(tabId);
    click("terminal-credential-reentry-open-btn");
    typeInto("terminal-credential-reentry-secret", "n3w-pw");
    return tabId;
  }

  async function reconnect(tabId: string) {
    click("terminal-credential-reentry-submit");
    await flush();
    harness.transport.setSession(tabId, connected());
    await flushSessionRegion();
    await flush();
  }

  it("offers the shared save row unticked; ticking only ticks, no chooser (#9016)", async () => {
    await openForm();
    // The connection's save default never ticks it before a store is chosen.
    expect(q("terminal-credential-reentry-save-checkbox")?.getAttribute("data-state")).toBe(
      "unchecked"
    );
    expect(q("terminal-credential-reentry-save-label")?.className).toBe(
      "password-prompt__save-label"
    );
    expect(q("terminal-credential-reentry-save-choose-hint")).not.toBeNull();

    click("terminal-credential-reentry-save-checkbox");
    expect(q("terminal-credential-reentry-save-checkbox")?.getAttribute("data-state")).toBe(
      "checked"
    );
    // Never over the failed tab, before the reconnect.
    expect(useAppStore.getState().storageChooserOpen).toBe(false);
  });

  it("asks where to store only after the reconnect succeeds, then saves (#9016)", async () => {
    const tabId = await openForm();
    click("terminal-credential-reentry-save-checkbox");
    click("terminal-credential-reentry-submit");
    await flush();
    harness.transport.setSession(tabId, connecting());
    await flushSessionRegion();
    await flush();
    expect(useAppStore.getState().storageChooserOpen).toBe(false);

    harness.transport.setSession(tabId, connected());
    await flushSessionRegion();
    await flush();
    expect(useAppStore.getState().storageChooserOpen).toBe(true);
    expect(storeCredentialMock).not.toHaveBeenCalled();

    // The chooser switched the store before settling.
    await act(async () => {
      useAppStore.setState({
        credentialStoreStatus: { mode: "os_keychain", status: "unlocked", storageChosen: true },
      });
      useAppStore.getState().resolveStorageChoice("os_keychain");
    });
    await flush();
    expect(storeCredentialMock).toHaveBeenCalledWith("conn-1", "password", "n3w-pw", null);
  });

  it("never asks, and saves nothing, when the reconnect is rejected again (#9016)", async () => {
    const tabId = await openForm();
    click("terminal-credential-reentry-save-checkbox");
    click("terminal-credential-reentry-submit");
    await flush();
    harness.transport.setSession(tabId, authFailed());
    await flushSessionRegion();
    await flush();
    expect(useAppStore.getState().storageChooserOpen).toBe(false);
    expect(storeCredentialMock).not.toHaveBeenCalled();
  });

  it("saves nothing when the chooser is canceled", async () => {
    const tabId = await openForm();
    click("terminal-credential-reentry-save-checkbox");
    await reconnect(tabId);
    expect(useAppStore.getState().storageChooserOpen).toBe(true);
    await act(async () => {
      useAppStore.getState().resolveStorageChoice("canceled");
    });
    await flush();
    expect(storeCredentialMock).not.toHaveBeenCalled();
  });
});
