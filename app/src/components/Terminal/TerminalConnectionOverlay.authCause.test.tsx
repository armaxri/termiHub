/**
 * An SSH sign-in failure's cause on the terminal connection overlay (#8841,
 * #8842).
 *
 * A wrong key passphrase, a key the server refused and a sign-in method the
 * server does not accept used to share one screen, so each got the other's
 * fix. This pins the three screens: a wrong passphrase asks for the
 * passphrase again; a refused key keeps "Key not accepted"; a method the
 * server does not accept names what it accepts and leads with Edit
 * connection, with no way to re-enter the same secret.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ConnectionConfig } from "@/types/terminal";
import type { SshAuthFailure } from "@/types/generated/SshAuthFailure";

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  storeCredential: () => Promise.resolve(undefined),
  validateSshKey: () => Promise.resolve(null),
  getHomeDir: () => Promise.resolve("/home/u"),
  localListDir: () => Promise.resolve([]),
}));

vi.mock("@/utils/ensureCredentialStoreUnlocked", () => ({
  ensureCredentialStoreUnlocked: () => Promise.resolve(true),
}));

import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import {
  flushSessionRegion,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import { connectionErrorKindFromCode } from "@/utils/connectionErrorHints";
import { TerminalConnectionOverlay } from "./TerminalConnectionOverlay";

installSessionLifecycleHarness();

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const overlay = () => q("terminal-connection-overlay") as HTMLElement;
const heading = () => overlay().querySelector(".ui-content-overlay__heading")?.textContent;
const actionIds = () =>
  Array.from(overlay().querySelectorAll(".ui-content-overlay__actions button")).map((el) =>
    el.getAttribute("data-testid")
  );

const PASSWORD = { host: "srv", username: "alice", authMethod: "password", savePassword: true };
const KEY = {
  host: "srv",
  username: "alice",
  authMethod: "key",
  keyPath: "/home/u/.ssh/id_ed25519",
  savePassword: true,
};

function sshTab(settings: Record<string, unknown>): string {
  const config = { type: "ssh", config: settings } as ConnectionConfig;
  return useAppStore.getState().addTab("Server", "ssh", config, { connectionId: "conn-1" });
}

/** Record the failure exactly as `Terminal` does from the parsed envelope. */
function renderFailure(tabId: string, failure: SshAuthFailure) {
  useAppStore
    .getState()
    .setTerminalSpawnError(
      tabId,
      "Authentication failed",
      connectionErrorKindFromCode("auth_failed", failure),
      undefined,
      failure.reason === "methodNotOffered" ? failure.acceptedMethods : undefined
    );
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

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({
    credentialStoreStatus: { mode: "master_password", status: "unlocked" },
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("TerminalConnectionOverlay — SSH sign-in failure causes (#8841, #8842)", () => {
  it("asks for the passphrase again when it does not unlock the key", async () => {
    renderFailure(sshTab(KEY), { reason: "passphraseWrong", acceptedMethods: [] });
    await flushSessionRegion();
    expect(heading()).toBe("Wrong passphrase");
    expect(overlay().textContent).toContain("The passphrase doesn't unlock the key id_ed25519.");
    expect(overlay().textContent).not.toContain("authorized_keys");
    expect(actionIds()[0]).toBe("terminal-credential-reentry-open-btn");
  });

  it("keeps 'Key not accepted' and the authorized_keys hint for a refused key", async () => {
    renderFailure(sshTab(KEY), { reason: "keyRefused", acceptedMethods: ["publickey"] });
    await flushSessionRegion();
    expect(heading()).toBe("Key not accepted");
    expect(overlay().textContent).toContain("authorized_keys");
    expect(overlay().textContent).not.toContain("passphrase doesn't unlock");
  });

  it("names the accepted methods and leads with Edit connection, never re-entry", async () => {
    renderFailure(sshTab(PASSWORD), {
      reason: "methodNotOffered",
      acceptedMethods: ["publickey", "keyboard-interactive"],
    });
    await flushSessionRegion();
    expect(heading()).toBe("This server doesn't accept password sign-in");
    expect(overlay().textContent).toContain(
      "It accepts: public key, keyboard-interactive / one-time code."
    );
    expect(q("terminal-credential-reentry-open-btn")).toBeNull();
    expect(actionIds()[0]).toBe("terminal-connection-edit-btn");
  });

  it("heads a key connection to a password-only server 'key sign-in'", async () => {
    renderFailure(sshTab(KEY), { reason: "methodNotOffered", acceptedMethods: ["password"] });
    await flushSessionRegion();
    expect(heading()).toBe("This server doesn't accept key sign-in");
    expect(overlay().textContent).toContain("It accepts: password.");
    expect(q("terminal-credential-reentry-open-btn")).toBeNull();
  });
});
