/**
 * Test Connection credential resolution (#3284).
 *
 * Test probes a connection without saving it. When the live form does not carry
 * the secret (a stored-vault password, or a passphrase-protected key), Test must
 * resolve it the same way Save and connect does — stored credential first, else a
 * prompt — but in a non-persisting mode: it never saves the connection, never
 * stores the secret, never opens a tab, and never writes the secret into the
 * form. A dismissed prompt cancels the test cleanly with no auth-failure toast.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import {
  connected,
  flushSessionRegion,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { ConnectionEditor } from "./ConnectionEditor";
import { PasswordPrompt } from "@/components/PasswordPrompt/PasswordPrompt";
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

const SSH_TYPE: ConnectionTypeInfo = {
  typeId: "ssh",
  displayName: "SSH",
  icon: "ssh",
  schema: {
    groups: [
      {
        key: "conn",
        label: "Connection",
        fields: [
          { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
          { key: "username", label: "Username", fieldType: { type: "text" }, required: true },
          {
            key: "authMethod",
            label: "Auth Method",
            fieldType: {
              type: "select",
              options: [
                { value: "password", label: "Password" },
                { value: "key", label: "Key" },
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
          {
            key: "keyPath",
            label: "Key",
            fieldType: { type: "text" },
            required: false,
            visibleWhen: { field: "authMethod", equals: "key" },
          },
          {
            key: "savePassword",
            label: "Save Password",
            fieldType: { type: "boolean" },
            required: false,
          },
        ],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
};

/** Saved password-auth connection whose password lives only in the vault. */
const CONN_STORED_PW: SavedConnection = {
  id: "ssh-pw",
  name: "Vault Server",
  config: {
    type: "ssh",
    config: { host: "10.0.0.1", username: "admin", authMethod: "password", savePassword: true },
  },
  folderId: null,
};

/** Saved key-auth connection with an (encrypted) key and no saved passphrase. */
const CONN_KEY: SavedConnection = {
  id: "ssh-key",
  name: "Key Server",
  config: {
    type: "ssh",
    config: {
      host: "10.0.0.2",
      username: "admin",
      authMethod: "key",
      keyPath: "/home/a/.ssh/id_enc",
      savePassword: false,
    },
  },
  folderId: null,
};

/** Saved password-auth connection with the password carried in the config. */
const CONN_TYPED_PW: SavedConnection = {
  id: "ssh-typed",
  name: "Typed Server",
  config: {
    type: "ssh",
    config: { host: "10.0.0.3", username: "admin", authMethod: "password", password: "typed" },
  },
  folderId: null,
};

let container: HTMLDivElement;
let root: Root;
type AppState = ReturnType<typeof useAppStore.getState>;
let requestPassword: ReturnType<typeof vi.fn<AppState["requestPassword"]>>;
let addTab: ReturnType<typeof vi.fn<AppState["addTab"]>>;

function render(connectionId: string, { withPrompt = false } = {}) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor
          tabId="tab-test-cred"
          meta={{ connectionId, folderId: null }}
          isVisible={true}
        />
        {withPrompt && <PasswordPrompt />}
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

/** Open the Radix type-select and return its rendered option elements. */
function openTypeOptions(): HTMLElement[] {
  const trigger = container.querySelector<HTMLElement>(
    '[data-testid="connection-editor-type-select"]'
  )!;
  for (let i = 0; i < 3 && document.querySelectorAll(".ui-select__item").length === 0; i++) {
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
    });
  }
  return Array.from(document.querySelectorAll<HTMLElement>(".ui-select__item"));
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

async function clickTest() {
  await clickButton("connection-editor-test");
}

function commandCalls(cmd: string) {
  return mockedInvoke.mock.calls.filter((c) => c[0] === cmd);
}

function testedSettings(): Record<string, unknown> {
  const calls = commandCalls("test_connection");
  expect(calls).toHaveLength(1);
  return (calls[0][1] as { settings: Record<string, unknown> }).settings;
}

/** The footer says the test was canceled, and why (#9891). */
function expectTestCanceledLine(detail: string) {
  const line = container.querySelector<HTMLElement>(
    '[data-testid="connection-editor-test-result"]'
  );
  expect(line?.textContent).toContain("Test canceled");
  expect(line?.textContent).toContain(detail);
  expect(
    container
      .querySelector('[data-testid="connection-editor-test"]')
      ?.getAttribute("data-test-outcome")
  ).toBe("canceled");
}

/** Nothing was persisted and no session was opened. */
function expectNothingPersisted() {
  expect(commandCalls("store_credential")).toHaveLength(0);
  expect(commandCalls("save_connection")).toHaveLength(0);
  expect(addTab).not.toHaveBeenCalled();
}

function mockBackend({
  stored = null,
  keyEncrypted = false,
}: {
  stored?: string | null;
  keyEncrypted?: boolean;
}) {
  mockedInvoke.mockImplementation((cmd) => {
    if (cmd === "resolve_credential") return Promise.resolve(stored);
    if (cmd === "is_ssh_key_encrypted") return Promise.resolve(keyEncrypted);
    return Promise.resolve(undefined);
  });
}

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

describe("ConnectionEditor — Test Connection credential resolution (#3284)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    requestPassword = vi.fn<AppState["requestPassword"]>();
    addTab = vi.fn<AppState["addTab"]>();
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [SSH_TYPE],
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
      requestPassword,
      addTab,
    });
    seedConnectionsRegion({ connections: [CONN_STORED_PW, CONN_KEY, CONN_TYPED_PW] });
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("uses the stored credential without prompting and persists nothing", async () => {
    mockBackend({ stored: "vault-secret" });
    render(CONN_STORED_PW.id);
    await flush();

    await clickTest();

    expect(requestPassword).not.toHaveBeenCalled();
    expect(commandCalls("resolve_credential")[0][1]).toMatchObject({
      connectionId: CONN_STORED_PW.id,
      credentialType: "password",
    });
    expect(testedSettings().password).toBe("vault-secret");
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expectNothingPersisted();
    // The secret must not leak into form state.
    const pw = container.querySelector<HTMLInputElement>('[data-testid="field-password"]');
    expect(pw?.value ?? "").toBe("");
  });

  it("prompts for a passphrase-protected key and never stores the entry", async () => {
    mockBackend({ keyEncrypted: true });
    // Even with the prompt's "Save" box checked, Test must not store it.
    requestPassword.mockResolvedValue({ password: "key-pass", shouldSave: true });
    render(CONN_KEY.id);
    await flush();

    await clickTest();

    expect(requestPassword).toHaveBeenCalledWith("10.0.0.2", "admin", "", "key_passphrase", {
      allowSave: false,
      // The form's name titles the prompt (#4475).
      label: "Key Server",
      // The transport titles it, and the key file is named (#5617).
      transport: "SSH",
      keyPath: "/home/a/.ssh/id_enc",
    });
    expect(testedSettings().password).toBe("key-pass");
    expect(toastSuccess).not.toHaveBeenCalled();
    expectNothingPersisted();
  });

  it("prompts on an unsaved (new) connection without a vault lookup", async () => {
    mockBackend({ stored: "should-not-be-used" });
    requestPassword.mockResolvedValue({ password: "entered", shouldSave: false });
    render("new");
    await flush();
    const ssh = openTypeOptions().find((o) => o.getAttribute("data-value") === "ssh");
    expect(ssh).toBeTruthy();
    act(() => ssh!.click());
    await flush();
    setInput('[data-testid="connection-editor-name-input"]', "Brand New");
    setInput('[data-testid="field-host"]', "10.0.0.9");
    setInput('[data-testid="field-username"]', "root");
    await flush();

    await clickTest();

    expect(commandCalls("resolve_credential")).toHaveLength(0);
    expect(requestPassword).toHaveBeenCalledWith("10.0.0.9", "root", "", "password", {
      allowSave: false,
      label: "Brand New",
      transport: "SSH",
    });
    expect(testedSettings().password).toBe("entered");
    expectNothingPersisted();
    expect(currentConnectionsView().connections).toHaveLength(3);
  });

  it("cancels cleanly when the prompt is dismissed — no probe, no auth-failure toast", async () => {
    mockBackend({ keyEncrypted: true });
    requestPassword.mockResolvedValue(null);
    render(CONN_KEY.id);
    await flush();

    await clickTest();

    expect(commandCalls("test_connection")).toHaveLength(0);
    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    // The outcome reads in the footer like Cancel test's, not in a toast (#9891).
    expect(toastInfo).not.toHaveBeenCalled();
    expectTestCanceledLine("No password entered.");
    expectNothingPersisted();
  });

  it("cancels cleanly when the store unlock dialog is dismissed", async () => {
    mockBackend({ stored: "vault-secret" });
    const requestUnlockOutcome = vi.fn().mockResolvedValue("canceled");
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "locked" },
      requestUnlockOutcome,
    });
    render(CONN_STORED_PW.id);
    await flush();

    await clickTest();

    expect(requestUnlockOutcome).toHaveBeenCalled();
    expect(commandCalls("test_connection")).toHaveLength(0);
    expect(toastError).not.toHaveBeenCalled();
    expect(toastInfo).not.toHaveBeenCalled();
    expectTestCanceledLine("Saved passwords stayed locked.");
    expectNothingPersisted();
  });

  it("leaves the typed-password path unchanged (no vault lookup, no prompt)", async () => {
    mockBackend({ stored: "vault-secret" });
    render(CONN_TYPED_PW.id);
    await flush();

    await clickTest();

    expect(commandCalls("resolve_credential")).toHaveLength(0);
    expect(requestPassword).not.toHaveBeenCalled();
    expect(testedSettings().password).toBe("typed");
    expectNothingPersisted();
  });
});

/**
 * #3316: Test never persists a prompt-entered secret, so the real prompt it
 * opens must offer no Save control — while Save and connect's prompt still does.
 * Uses the real store `requestPassword` and the real `PasswordPrompt`.
 */
/** The tab the mocked `addTab` opens for Save and connect. */
const SAVE_CONNECT_TAB = "tab-save-connect";
const sessions = installSessionLifecycleHarness();

describe("ConnectionEditor — password prompt Save control (#3316)", () => {
  const saveBox = () => document.querySelector('[data-testid="password-prompt-save-checkbox"]');
  const promptInput = () => document.querySelector('[data-testid="password-prompt-input"]');

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    addTab = vi.fn<AppState["addTab"]>(() => SAVE_CONNECT_TAB);
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [SSH_TYPE],
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
      addTab,
    });
    seedConnectionsRegion({ connections: [CONN_STORED_PW, CONN_KEY, CONN_TYPED_PW] });
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => useAppStore.getState().dismissPasswordPrompt());
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("the prompt opened by Test shows no Save control and stores nothing", async () => {
    mockBackend({ keyEncrypted: true });
    render(CONN_KEY.id, { withPrompt: true });
    await flush();

    await clickTest();

    expect(promptInput()).not.toBeNull();
    expect(saveBox()).toBeNull();

    // Even a submit that claims "save" cannot report one from this prompt.
    act(() => useAppStore.getState().submitPassword("key-pass", true));
    await flush();

    expect(testedSettings().password).toBe("key-pass");
    expectNothingPersisted();
  });

  it("the prompt opened by Save and connect still shows the Save control", async () => {
    mockBackend({ keyEncrypted: true });
    render(CONN_KEY.id, { withPrompt: true });
    await flush();

    await clickButton("connection-editor-save-connect");

    expect(promptInput()).not.toBeNull();
    expect(saveBox()).not.toBeNull();
    // The connection's name titles the prompt (#4475).
    expect(useAppStore.getState().passwordPromptLabel).toBe("Key Server");

    // That prompt's own Save choice decides the store (#4474), once the
    // connect succeeds (#5156).
    act(() => useAppStore.getState().submitPassword("key-pass", true));
    await flush();
    expect(commandCalls("store_credential")).toHaveLength(0);
    sessions.transport.setSession(SAVE_CONNECT_TAB, connected());
    await flushSessionRegion();
    await flush();
    expect(commandCalls("store_credential")).toHaveLength(1);
  });

  it("names the connection in the prompt opened by Test (#4475)", async () => {
    mockBackend({ keyEncrypted: true });
    render(CONN_KEY.id, { withPrompt: true });
    await flush();

    await clickTest();

    expect(useAppStore.getState().passwordPromptLabel).toBe("Key Server");
    // The name sits on its own line, not in the title (#5617).
    expect(document.querySelector(".ui-modal__title")?.textContent).toBe("SSH key passphrase");
    expect(
      document.querySelector('[data-testid="password-prompt-connection"]')?.textContent
    ).toContain("Key Server");
  });
});
