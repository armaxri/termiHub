/**
 * Connection editor + shared named credentials (#3557): a connection that
 * references a shared credential hides its own password fields, resolves the
 * shared secret on connect without prompting, and keeps the reference through
 * later schema-form edits.
 */
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { flushMacrotask } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { fakeBackend, type FakeBackend } from "@/test/fakeBackend";
import { CONNECTION_EDITOR_MOUNT } from "@/test/connectionEditorBackend";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionTypeInfo, SavedConnection } from "@/types/connection";
import type { NamedCredentialEntry } from "@/types/generated/NamedCredentialEntry";
import type { ConnectionEditorFocusRequest } from "@/types/terminal";

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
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

let backend: FakeBackend;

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
            key: "savePassword",
            label: "Save Password",
            fieldType: { type: "boolean" },
            required: false,
          },
          { key: "shell", label: "Shell", fieldType: { type: "text" }, required: false },
        ],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
};

const SHARED: NamedCredentialEntry[] = [
  {
    credential: { id: "nc-pw", name: "Bastion", kind: "password", createdAt: "t" },
    usages: [],
  },
];

const CONN: SavedConnection = {
  id: "ssh-shared",
  name: "Uses shared",
  config: {
    type: "ssh",
    config: {
      host: "10.0.0.1",
      username: "ops",
      authMethod: "password",
      credentialRef: "nc-pw",
    },
  },
  folderId: null,
};

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    await flushMacrotask();
  });
}

function renderEditor(focusRequest?: ConnectionEditorFocusRequest) {
  act(() => {
    root.render(
      <TooltipProvider>
        <ConnectionEditor
          tabId="tab-shared-1"
          meta={{
            connectionId: CONN.id,
            folderId: null,
            ...(focusRequest ? { focusRequest } : {}),
          }}
          isVisible={true}
        />
      </TooltipProvider>
    );
  });
}

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

describe("ConnectionEditor — shared named credential (#3557)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    backend = fakeBackend({
      ...CONNECTION_EDITOR_MOUNT,
      list_named_credentials: () => SHARED,
      resolve_named_credential: () => ({ secret: "shared-secret", missing: null }),
      resolve_credential: () => "stale-own",
      save_connection: ({ connection }) => connection.id,
      load_connections_and_folders: () => ({
        connections: [CONN],
        folders: [],
        agents: [],
        externalErrors: [],
      }),
    });
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [SSH_TYPE],
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    seedConnectionsRegion({ connections: [CONN] });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("shows the picker and hides the connection's own password fields", async () => {
    renderEditor();
    await flush();

    expect(query("named-credential-picker")).not.toBeNull();
    expect(query("named-credential-select")?.textContent).toContain("Bastion");
    expect(query("field-password")).toBeNull();
    expect(query("field-savePassword")).toBeNull();
  });

  it("lands on the Password source for the prompt's Edit connection (#9754)", async () => {
    renderEditor({ field: "credentialRef", nonce: 1 });
    // The editor polls animation frames for the field.
    for (let i = 0; i < 10; i++) await flush();

    expect(document.activeElement).toBe(query("named-credential-select"));
  });

  it("keeps the reference through a later schema-field edit and save", async () => {
    renderEditor();
    await flush();

    const shell = query("field-shell") as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(shell, "/bin/zsh");
      shell.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();

    act(() => {
      (query("connection-editor-save") as HTMLButtonElement).click();
    });
    await flush();

    const [saveCall] = backend.callsTo("save_connection");
    const persisted = saveCall.connection;
    const cfg = persisted.config.config as Record<string, unknown>;
    expect(cfg.shell).toBe("/bin/zsh");
    expect(cfg.credentialRef).toBe("nc-pw");
  });

  it("Save and connect uses the shared secret without prompting", async () => {
    renderEditor();
    await flush();

    await act(async () => {
      (query("connection-editor-save-connect") as HTMLButtonElement).click();
    });
    await flush();

    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
    expect(invoke).toHaveBeenCalledWith("resolve_named_credential", {
      id: "nc-pw",
      credentialType: "password",
    });
    expect(backend.callsTo("resolve_credential")).toEqual([]);
  });
});

describe("ConnectionEditor — key path before passphrase source (#6561)", () => {
  const KEY_TYPE: ConnectionTypeInfo = {
    ...SSH_TYPE,
    schema: {
      groups: [
        {
          ...SSH_TYPE.schema.groups[0],
          fields: [
            ...SSH_TYPE.schema.groups[0].fields.slice(0, 4),
            {
              key: "keyPath",
              label: "Key path",
              fieldType: { type: "text" },
              required: false,
              visibleWhen: { field: "authMethod", equals: "key" },
            },
            ...SSH_TYPE.schema.groups[0].fields.slice(4),
          ],
        },
      ],
    },
  };
  const KEY_CONN: SavedConnection = {
    ...CONN,
    id: "ssh-key-shared",
    config: {
      type: "ssh",
      config: {
        host: "10.0.0.1",
        username: "ops",
        authMethod: "key",
        keyPath: "~/.ssh/id_ed25519",
        credentialRef: "nc-key",
      },
    },
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    backend = fakeBackend({
      ...CONNECTION_EDITOR_MOUNT,
      list_named_credentials: () => [
        {
          credential: { id: "nc-key", name: "Deploy key", kind: "key_passphrase", createdAt: "t" },
          usages: [],
        },
      ],
      load_connections_and_folders: () => ({
        connections: [KEY_CONN],
        folders: [],
        agents: [],
        externalErrors: [],
      }),
    });
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [KEY_TYPE],
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    seedConnectionsRegion({ connections: [KEY_CONN] });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders Key path above Passphrase source", async () => {
    act(() => {
      root.render(
        <TooltipProvider>
          <ConnectionEditor
            tabId="tab-shared-key"
            meta={{ connectionId: KEY_CONN.id, folderId: null }}
            isVisible={true}
          />
        </TooltipProvider>
      );
    });
    await flush();

    const keyPath = query("field-keyPath");
    const picker = query("named-credential-picker");
    expect(keyPath).not.toBeNull();
    expect(picker?.textContent).toContain("Passphrase source");
    expect(
      keyPath!.compareDocumentPosition(picker!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});
