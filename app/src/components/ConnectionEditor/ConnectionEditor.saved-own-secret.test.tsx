/**
 * A connection's own saved password and key passphrase in the editor (#6965):
 * the same "saved · Clear / Undo" row as the other stored secrets, learned
 * from the store's key names — never by reading the value, which can raise an
 * OS keychain prompt. A cleared one is removed on Save, before persisting.
 * Unticking "Save credentials" reads as removing them, in place (#6978).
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
import type { StoredConnectionSecrets } from "@/types/generated/StoredConnectionSecrets";
import { errorMessage } from "@/utils/errorMessage";

const toastError = vi.fn();
const toastInfo = vi.fn();
const toastFailure = vi.fn();

vi.mock("@/components/ui/Toast", async () => {
  const actual =
    await vi.importActual<typeof import("@/components/ui/Toast")>("@/components/ui/Toast");
  return {
    ...actual,
    toast: {
      success: vi.fn(),
      error: (...args: unknown[]) => toastError(...args),
      info: (...args: unknown[]) => toastInfo(...args),
      failure: (...args: unknown[]) => toastFailure(...args),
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

const SSH_TYPE = {
  typeId: "ssh",
  displayName: "SSH",
  icon: "terminal",
  schema: {
    groups: [
      {
        key: "connection",
        label: "Connection",
        fields: [
          { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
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
          {
            key: "keyPath",
            label: "Key path",
            fieldType: { type: "text" },
            required: false,
            visibleWhen: { field: "authMethod", equals: "key" },
          },
          {
            key: "savePassword",
            label: "Save credentials",
            fieldType: { type: "boolean" },
            required: false,
            default: false,
          },
        ],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
} as unknown as ConnectionTypeInfo;

const PASSWORD_CONN: SavedConnection = {
  id: "pw-1",
  name: "Web",
  config: {
    type: "ssh",
    config: { host: "10.0.0.1", authMethod: "password", savePassword: true },
  },
  folderId: null,
};

const KEY_CONN: SavedConnection = {
  id: "key-1",
  name: "Bastion",
  config: {
    type: "ssh",
    config: {
      host: "10.0.0.2",
      authMethod: "key",
      keyPath: "~/.ssh/id_ed25519",
      savePassword: true,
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
          tabId="tab-test-own-secret"
          meta={{ connectionId, folderId: null }}
          isVisible={true}
        />
      </TooltipProvider>
    );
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

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function mockBackend(
  stored: StoredConnectionSecrets | null,
  opts: { failClear?: string } = {}
): void {
  mockedInvoke.mockImplementation((cmd) => {
    if (cmd === "list_stored_connection_secrets") return Promise.resolve(stored);
    if (cmd === "list_stored_field_secret_keys") return Promise.resolve(null);
    if (cmd === "clear_connection_secrets" && opts.failClear) {
      return Promise.reject(new Error(opts.failClear));
    }
    if (cmd === "save_connection") return Promise.resolve("saved-id");
    return Promise.resolve(undefined);
  });
}

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

describe("ConnectionEditor — the connection's own saved secrets (#6965)", () => {
  let requestUnlock: ReturnType<typeof vi.fn<() => Promise<boolean>>>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    requestUnlock = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [SSH_TYPE],
      credentialStoreStatus: { mode: "os_keychain", status: "unlocked" },
      requestUnlock,
    });
    seedConnectionsRegion({ connections: [PASSWORD_CONN, KEY_CONN] });
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("shows the saved password with Clear and never reads its value", async () => {
    mockBackend({ password: true, keyPassphrase: false });
    render(PASSWORD_CONN.id);
    await flush();

    expect(commandCalls("list_stored_connection_secrets")[0][1]).toEqual({
      connectionId: PASSWORD_CONN.id,
      sourceFile: null,
    });
    expect(query("field-password-secret-saved")?.textContent).toBe(
      "Password saved in credential store"
    );
    expect(query("field-password-secret-clear")).toBeTruthy();
    expect(commandCalls("resolve_credential")).toHaveLength(0);
  });

  it("shows the saved key passphrase under the key path", async () => {
    mockBackend({ password: false, keyPassphrase: true });
    render(KEY_CONN.id);
    await flush();

    expect(query("field-keyPath-secret-saved")?.textContent).toBe(
      "Key passphrase saved in credential store"
    );
    expect(commandCalls("resolve_credential")).toHaveLength(0);
  });

  it("Clear then Save removes the saved password before persisting", async () => {
    mockBackend({ password: true, keyPassphrase: false });
    render(PASSWORD_CONN.id);
    await flush();

    await clickButton("field-password-secret-clear");
    expect(query("field-password-secret-cleared")?.textContent).toBe(
      "Saved password will be removed on save"
    );
    await clickButton("connection-editor-save");
    await flush();

    const clears = commandCalls("clear_connection_secrets");
    expect(clears).toHaveLength(1);
    expect(clears[0][1]).toEqual({
      connectionId: PASSWORD_CONN.id,
      sourceFile: null,
      password: true,
      keyPassphrase: false,
    });
    const order = mockedInvoke.mock.calls.map((c) => c[0]);
    expect(order.indexOf("clear_connection_secrets")).toBeLessThan(
      order.indexOf("save_connection")
    );
  });

  it("Undo takes the clear back: Save removes nothing", async () => {
    mockBackend({ password: true, keyPassphrase: false });
    render(PASSWORD_CONN.id);
    await flush();

    await clickButton("field-password-secret-clear");
    await clickButton("field-password-secret-undo");

    expect(query("field-password-secret-saved")).toBeTruthy();
    expect(commandCalls("clear_connection_secrets")).toHaveLength(0);
  });

  it("a refused removal stops the save and says why", async () => {
    mockBackend(
      { password: true, keyPassphrase: false },
      { failClear: "unlock the credential store and save again" }
    );
    render(PASSWORD_CONN.id);
    await flush();

    await clickButton("field-password-secret-clear");
    await clickButton("connection-editor-save");
    await flush();

    expect(commandCalls("save_connection")).toHaveLength(0);
    expect(toastFailure).toHaveBeenCalledTimes(1);
    const shown = toastFailure.mock.calls[0][0] as { title: string; reason: unknown };
    expect(shown.title).toBe("Couldn't remove the saved password");
    expect(errorMessage(shown.reason)).toContain("unlock the credential store and save again");
  });

  it("unticking Save credentials marks the saved password as removed on save (#6978)", async () => {
    mockBackend({ password: true, keyPassphrase: false });
    render(PASSWORD_CONN.id);
    await flush();

    act(() => (query("field-savePassword") as HTMLButtonElement).click());
    await flush();

    expect(query("field-password-secret-cleared")?.textContent).toBe(
      "Saved password will be removed on save"
    );
    // The backend's save removes it (#6963); no separate clear is sent.
    await clickButton("connection-editor-save");
    await flush();
    expect(commandCalls("clear_connection_secrets")).toHaveLength(0);
    expect(commandCalls("save_connection")).toHaveLength(1);
  });

  it("shows nothing while the store cannot list its keys", async () => {
    mockBackend(null);
    render(PASSWORD_CONN.id);
    await flush();

    expect(query("field-password-stored-secret")).toBeNull();
  });

  it("does not ask the backend with credential storage off", async () => {
    mockBackend({ password: true, keyPassphrase: false });
    useAppStore.setState({ credentialStoreStatus: { mode: "none", status: "unavailable" } });
    render(PASSWORD_CONN.id);
    await flush();

    expect(commandCalls("list_stored_connection_secrets")).toHaveLength(0);
    expect(query("field-password-stored-secret")).toBeNull();
  });
});
