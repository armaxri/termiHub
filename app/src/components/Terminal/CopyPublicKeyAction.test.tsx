/**
 * A rejected key sign-in offers the key's public key (#7075): "Copy public
 * key" on the connect-failure overlay and in the re-entry form, read by the
 * editor's backend command (`read_ssh_public_key`). Password auth and an
 * agent-hosted key get none.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import type { ConnectionConfig } from "@/types/terminal";

const readSshPublicKeyMock = vi.fn<(path: string) => Promise<string>>();
const installSshPublicKeyMock = vi.fn<(request: Record<string, unknown>) => Promise<unknown>>();

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  readSshPublicKey: (path: string) => readSshPublicKeyMock(path),
  installSshPublicKey: (request: Record<string, unknown>) => installSshPublicKeyMock(request),
  validateSshKey: () => Promise.resolve(null),
  getHomeDir: () => Promise.resolve("/home/u"),
  localListDir: () => Promise.resolve([]),
}));

import { t } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import {
  flushSessionRegion,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import { TerminalConnectionOverlay } from "./TerminalConnectionOverlay";
import { CredentialReentry } from "./CredentialReentry";

installSessionLifecycleHarness();

const PUBLIC_KEY = "ssh-ed25519 AAAAC3Nza me@box";
const KEY = { host: "srv", username: "alice", authMethod: "key", keyPath: "/home/u/.ssh/id_new" };
const PASSWORD = { host: "srv", username: "alice", authMethod: "password" };

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function click(testId: string) {
  const el = q(testId);
  if (!el) throw new Error(`missing ${testId}`);
  await act(async () => {
    el.click();
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

function sshTab(settings: Record<string, unknown>, agent = false): string {
  const config: ConnectionConfig = agent
    ? ({
        type: "remote-session",
        config: { agentId: "agent-1", sessionType: "ssh", ...settings },
      } as ConnectionConfig)
    : ({ type: "ssh", config: settings } as ConnectionConfig);
  return useAppStore.getState().addTab("Server", agent ? "remote-session" : "ssh", config, {
    connectionId: "conn-1",
  });
}

async function renderRejected(tabId: string, viaAgent = false) {
  useAppStore.getState().setTerminalSpawnError(tabId, "Permission denied (publickey).", "auth");
  act(() => {
    root.render(
      withTooltip(
        <TerminalConnectionOverlay
          tabId={tabId}
          panelId="p"
          tabTitle="Server"
          sessionType="ssh"
          viaAgent={viaAgent}
          isVisible
        />
      )
    );
  });
  await flushSessionRegion();
}

const hintText = () =>
  q("terminal-connection-overlay")!.querySelector(".terminal-connection-overlay__hint-text")
    ?.textContent;

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({
    credentialStoreStatus: { mode: "master_password", status: "unlocked" },
  });
  readSshPublicKeyMock.mockReset().mockResolvedValue(PUBLIC_KEY);
  installSshPublicKeyMock.mockReset().mockResolvedValue({ kind: "installed" });
  vi.mocked(writeClipboard).mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("rejected key sign-in (#7075)", () => {
  it("names the likely cause: the key is not in authorized_keys", async () => {
    await renderRejected(sshTab(KEY));
    expect(hintText()).toContain("did not accept the key");
    expect(hintText()).toContain("~/.ssh/authorized_keys");
  });

  it("copies the key's public key from the overlay", async () => {
    await renderRejected(sshTab(KEY));
    await click("terminal-connection-copy-public-key");
    expect(readSshPublicKeyMock).toHaveBeenCalledWith("/home/u/.ssh/id_new");
    expect(writeClipboard).toHaveBeenCalledWith(PUBLIC_KEY);
    expect(q("terminal-connection-copy-public-key-status")?.textContent).toContain(
      "Public key copied"
    );
  });

  it("says why a copy failed, in place", async () => {
    readSshPublicKeyMock.mockRejectedValue(new Error("No public key next to the key file"));
    await renderRejected(sshTab(KEY));
    await click("terminal-connection-copy-public-key");
    expect(writeClipboard).not.toHaveBeenCalled();
    const status = q("terminal-connection-copy-public-key-status");
    expect(status?.getAttribute("data-kind")).toBe("error");
    // The one failure wording (#8650), then the reason.
    expect(status?.textContent).toContain(t("connection.publicKey.copyFailed"));
    expect(status?.textContent).toContain("No public key next to the key file");
  });

  it("shows it once on the overlay, not again in its re-entry form", async () => {
    await renderRejected(sshTab(KEY));
    await click("terminal-credential-reentry-open-btn");
    expect(q("terminal-connection-copy-public-key")).not.toBeNull();
    expect(q("terminal-credential-reentry-copy-public-key")).toBeNull();
  });

  it("offers Copy public key in a re-entry form on its own", async () => {
    const tabId = sshTab(KEY);
    act(() => root.render(withTooltip(<CredentialReentry tabId={tabId} />)));
    await click("terminal-credential-reentry-open-btn");
    await click("terminal-credential-reentry-copy-public-key");
    expect(readSshPublicKeyMock).toHaveBeenCalledWith("/home/u/.ssh/id_new");
    expect(writeClipboard).toHaveBeenCalledWith(PUBLIC_KEY);
  });

  it("keeps the password hint and offers no key action for password auth", async () => {
    await renderRejected(sshTab(PASSWORD));
    expect(hintText()).toBe("The server rejected the sign-in. Check the user name and password.");
    expect(q("terminal-connection-copy-public-key")).toBeNull();
    await click("terminal-credential-reentry-open-btn");
    expect(q("terminal-credential-reentry-copy-public-key")).toBeNull();
  });

  it("hides Copy public key for a key on an agent's host", async () => {
    await renderRejected(sshTab(KEY, true), true);
    expect(q("terminal-connection-copy-public-key")).toBeNull();
    await click("terminal-credential-reentry-open-btn");
    expect(q("terminal-credential-reentry-copy-public-key")).toBeNull();
  });
});

describe("Install on server from the Key not accepted screen (#10127)", () => {
  function typeInto(testId: string, value: string) {
    const input = q(testId) as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("offers Install on server beside Copy public key", async () => {
    await renderRejected(sshTab(KEY));
    expect(q("terminal-connection-copy-public-key")).not.toBeNull();
    expect(q("terminal-connection-install-key")?.textContent).toContain("Install on server");
  });

  it("installs with the tab's settings and reconnects from the dialog", async () => {
    const retry = vi.fn();
    useAppStore.setState({ retryTerminalSpawn: retry });
    const tabId = sshTab(KEY);
    await renderRejected(tabId);
    await click("terminal-connection-install-key");
    expect(q("install-ssh-key-target")?.textContent).toContain("alice@srv");
    typeInto("install-ssh-key-password", "pw");
    await click("install-ssh-key-submit");
    expect(installSshPublicKeyMock).toHaveBeenCalledTimes(1);
    expect(installSshPublicKeyMock.mock.calls[0][0]).toMatchObject({
      settings: KEY,
      keyPath: "/home/u/.ssh/id_new",
      password: "pw",
    });
    expect(q("install-ssh-key-done")?.textContent).toBe("Reconnect");
    await click("install-ssh-key-done");
    expect(retry).toHaveBeenCalledWith(tabId);
    expect(q("install-ssh-key-title")).toBeNull();
  });

  it("offers no install for password auth or a key on an agent's host", async () => {
    await renderRejected(sshTab(PASSWORD));
    expect(q("terminal-connection-install-key")).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    await renderRejected(sshTab(KEY, true), true);
    expect(q("terminal-connection-install-key")).toBeNull();
  });
});
