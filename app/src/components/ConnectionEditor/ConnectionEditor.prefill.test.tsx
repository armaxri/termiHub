import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { fakeBackend } from "@/test/fakeBackend";
import { CONNECTION_EDITOR_MOUNT } from "@/test/connectionEditorBackend";
import { useAppStore } from "@/store/appStore";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionTypeInfo, SavedConnection } from "@/types/connection";
import type { ConnectionEditorMeta } from "@/types/terminal";
import type { SettingsField } from "@/types/generated/SettingsField";

// ---------------------------------------------------------------------------
// #6685: a palette search that reads as a host opens a new connection editor
// with the host (and user/port when typed) filled in, as unsaved values.
// ---------------------------------------------------------------------------

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function field(key: string, defaultValue?: string): SettingsField {
  return {
    key,
    label: key,
    fieldType: { type: "text" },
    required: false,
    ...(defaultValue !== undefined ? { default: defaultValue } : {}),
  };
}

function type(typeId: string, fields: SettingsField[]): ConnectionTypeInfo {
  return {
    typeId,
    displayName: typeId.toUpperCase(),
    icon: typeId,
    schema: { groups: [{ key: "g", label: "Connection", fields }] },
    capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
  };
}

const TYPES: ConnectionTypeInfo[] = [
  type("local", [field("shell", "zsh")]),
  type("ssh", [field("host"), field("port", "22"), field("username"), field("keyPath", "~/.ssh")]),
];

let container: HTMLDivElement;
let root: Root;
let addConnection: ReturnType<typeof vi.fn<(c: SavedConnection) => Promise<string | null>>>;

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function renderEditor(meta: ConnectionEditorMeta): void {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor tabId="tab-prefill" meta={meta} isVisible={true} />
      </TooltipProvider>
    );
  });
}

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  resetRuntimeCache();
  addConnection = vi.fn((c: SavedConnection) => Promise.resolve<string | null>(c.id));
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    connectionTypes: TYPES,
    credentialStoreStatus: { mode: "none", status: "unlocked" },
    addConnection,
  });
  seedConnectionsRegion({ connections: [] });
  fakeBackend({ ...CONNECTION_EDITOR_MOUNT, resolve_credential: () => null });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("ConnectionEditor — prefilled new connection (#6685)", () => {
  it("opens on the prefilled type with the host filled in and the defaults kept", async () => {
    renderEditor({
      connectionId: "new",
      folderId: null,
      prefill: { type: "ssh", config: { host: "db01.example.com" } },
    });
    await flush();
    expect((q("field-host") as HTMLInputElement).value).toBe("db01.example.com");
    expect((q("field-port") as HTMLInputElement).value).toBe("22");
    expect(useAppStore.getState().editorDirtyTabs["tab-prefill"]).toBe(true);

    act(() => (q("connection-editor-save") as HTMLButtonElement).click());
    await flush();
    const saved = addConnection.mock.calls[0][0] as SavedConnection;
    expect(saved.config.type).toBe("ssh");
    expect(saved.config.config).toMatchObject({
      host: "db01.example.com",
      port: "22",
      keyPath: "~/.ssh",
    });
  });

  it("fills in the user and port when they were given", async () => {
    renderEditor({
      connectionId: "new",
      folderId: null,
      prefill: { type: "ssh", config: { host: "10.0.0.5", port: 2222, username: "admin" } },
    });
    await flush();
    expect((q("field-host") as HTMLInputElement).value).toBe("10.0.0.5");
    expect((q("field-port") as HTMLInputElement).value).toBe("2222");
    expect((q("field-username") as HTMLInputElement).value).toBe("admin");
  });

  it("saves a Recent session as a connection, key path kept, and marks it promoted (#10235)", async () => {
    const markHistoryPromoted = vi.fn(() => Promise.resolve());
    useAppStore.setState({ markHistoryPromoted });
    renderEditor({
      connectionId: "new",
      folderId: null,
      prefill: {
        type: "ssh",
        config: {
          host: "prod",
          port: "2222",
          username: "admin",
          keyPath: "~/.ssh/id_prod",
        },
        promotes: "ssh:admin@prod:2222",
      },
    });
    await flush();
    expect((q("field-keyPath") as HTMLInputElement).value).toBe("~/.ssh/id_prod");

    act(() => (q("connection-editor-save") as HTMLButtonElement).click());
    await flush();
    const saved = addConnection.mock.calls[0][0] as SavedConnection;
    expect(saved.config.config).toMatchObject({
      host: "prod",
      port: "2222",
      username: "admin",
      keyPath: "~/.ssh/id_prod",
    });
    expect(saved.config.config).not.toHaveProperty("promotes");
    expect(markHistoryPromoted).toHaveBeenCalledWith("ssh:admin@prod:2222");
  });

  it("marks nothing promoted for a prefill from elsewhere", async () => {
    const markHistoryPromoted = vi.fn(() => Promise.resolve());
    useAppStore.setState({ markHistoryPromoted });
    renderEditor({
      connectionId: "new",
      folderId: null,
      prefill: { type: "ssh", config: { host: "db01.example.com" } },
    });
    await flush();
    act(() => (q("connection-editor-save") as HTMLButtonElement).click());
    await flush();
    expect(addConnection).toHaveBeenCalledTimes(1);
    expect(markHistoryPromoted).not.toHaveBeenCalled();
  });

  it("ignores a prefill when editing a saved connection", async () => {
    seedConnectionsRegion({
      connections: [
        {
          id: "c1",
          name: "Saved",
          folderId: null,
          config: { type: "ssh", config: { host: "saved.example.com" } },
        },
      ],
    });
    renderEditor({
      connectionId: "c1",
      folderId: null,
      prefill: { type: "ssh", config: { host: "other.example.com" } },
    });
    await flush();
    expect((q("field-host") as HTMLInputElement).value).toBe("saved.example.com");
  });
});
