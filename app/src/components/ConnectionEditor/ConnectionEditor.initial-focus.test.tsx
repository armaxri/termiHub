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
// #9359: where the caret starts. A new connection starts on Type; one opened
// on a type or target starts on the first still-needed field (or the primary
// action when nothing is missing); editing starts on the Name, selected.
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

function field(key: string, defaultValue?: string, required = false): SettingsField {
  return {
    key,
    label: key,
    fieldType: { type: "text" },
    required,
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
  type("ssh", [
    field("host", undefined, true),
    field("port", "22"),
    field("username", undefined, true),
    field("keyPath", "~/.ssh"),
  ]),
];

let container: HTMLDivElement;
let root: Root;
let addConnection: ReturnType<typeof vi.fn<(c: SavedConnection) => Promise<string | null>>>;

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

/** Let effects, store loads and the editor's focus frames run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });
  }
}

function renderEditor(meta: ConnectionEditorMeta): void {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor tabId="tab-initial-focus" meta={meta} isVisible={true} />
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

describe("ConnectionEditor — initial focus (#9359)", () => {
  it("starts a new connection on Type", async () => {
    renderEditor({ connectionId: "new", folderId: null });
    await settle();
    expect(document.activeElement).toBe(q("connection-editor-type-select"));
  });

  it("starts a prefilled host-only SSH connection on the username", async () => {
    renderEditor({
      connectionId: "new",
      folderId: null,
      prefill: { type: "ssh", config: { host: "db01.example.com" } },
    });
    await settle();
    expect(document.activeElement).toBe(q("field-username"));
  });

  it("starts on the primary action when the prefill needs nothing more", async () => {
    renderEditor({
      connectionId: "new",
      folderId: null,
      prefill: { type: "ssh", config: { host: "10.0.0.5", username: "admin" } },
    });
    await settle();
    expect(document.activeElement).toBe(q("connection-editor-save-connect"));
  });

  it("starts editing on the Name, selected", async () => {
    seedConnectionsRegion({
      connections: [
        {
          id: "c1",
          name: "Saved",
          folderId: null,
          config: { type: "ssh", config: { host: "saved.example.com", username: "me" } },
        },
      ],
    });
    renderEditor({ connectionId: "c1", folderId: null });
    await settle();
    const name = q("connection-editor-name-input") as HTMLInputElement;
    expect(document.activeElement).toBe(name);
    expect(name.selectionStart).toBe(0);
    expect(name.selectionEnd).toBe("Saved".length);
  });
});
