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
import type { SettingsField } from "@/types/generated/SettingsField";

// ---------------------------------------------------------------------------
// #9357: a target typed into Host the way a terminal takes it
// (`ops@db01:2222`, `ssh://ops@db01`) is split into Host, Port and Username, so
// nothing is left "still needed" and Test does not look up `ops@db01`.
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

function text(key: string, defaultValue?: string): SettingsField {
  return {
    key,
    label: key,
    fieldType: { type: "text" },
    required: false,
    ...(defaultValue !== undefined ? { default: defaultValue } : {}),
  };
}

function type(typeId: string, displayName: string, fields: SettingsField[]): ConnectionTypeInfo {
  return {
    typeId,
    displayName,
    icon: typeId,
    schema: { groups: [{ key: "g", label: "Connection", fields }] },
    capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
  };
}

const TYPES: ConnectionTypeInfo[] = [
  type("local", "Local shell", [text("shell", "zsh")]),
  type("ssh", "SSH", [
    { ...text("host"), required: true },
    {
      key: "port",
      label: "Port",
      fieldType: { type: "number", min: 1, max: 65535 },
      required: true,
      default: 22,
    },
    { ...text("username"), required: true },
  ]),
];

let container: HTMLDivElement;
let root: Root;
let addConnection: ReturnType<typeof vi.fn<(c: SavedConnection) => Promise<string | null>>>;

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function nameInput(): HTMLInputElement {
  return q("connection-editor-name-input") as HTMLInputElement;
}

function setInput(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function renderEditor(connectionId = "new"): void {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor
          tabId="tab-derived"
          meta={{ connectionId, folderId: null }}
          isVisible={true}
        />
      </TooltipProvider>
    );
  });
}

/** Pick `typeId` in the Type select. */
async function chooseType(typeId: string): Promise<void> {
  const trigger = q("connection-editor-type-select");
  if (!trigger) throw new Error("type select trigger not found");
  for (let i = 0; i < 3 && document.querySelectorAll(".ui-select__item").length === 0; i++) {
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
    });
  }
  const option = Array.from(document.querySelectorAll<HTMLElement>(".ui-select__item")).find(
    (o) => o.getAttribute("data-value") === typeId
  );
  if (!option) throw new Error(`type option ${typeId} not found`);
  act(() => option.click());
  await flush();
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

function blurHost(value: string): void {
  const host = q("field-host") as HTMLInputElement;
  setInput(host, value);
  act(() => {
    host.dispatchEvent(new Event("focusout", { bubbles: true }));
  });
}

describe("ConnectionEditor — a typed target fills Host, Port and Username (#9357)", () => {
  it("splits ops@db01:2222 and leaves nothing still needed", async () => {
    renderEditor();
    await flush();
    await chooseType("ssh");
    expect(q("connection-editor-still-needed")?.textContent ?? "").toContain("username");

    blurHost("ops@db01:2222");
    await flush();

    expect((q("field-host") as HTMLInputElement).value).toBe("db01");
    expect((q("field-port") as HTMLInputElement).value).toBe("2222");
    expect((q("field-username") as HTMLInputElement).value).toBe("ops");
    expect(q("connection-editor-still-needed")?.textContent ?? "").toBe("");
    expect(nameInput().placeholder).toBe("ops@db01");
  });

  it("drops an ssh:// scheme from Host", async () => {
    renderEditor();
    await flush();
    await chooseType("ssh");

    blurHost("ssh://ops@db01");
    await flush();

    expect((q("field-host") as HTMLInputElement).value).toBe("db01");
    expect((q("field-username") as HTMLInputElement).value).toBe("ops");
    // This test type has no port default; only Port is left to fill.
    expect(q("connection-editor-still-needed")?.textContent ?? "").not.toMatch(/host|username/);
  });
});
