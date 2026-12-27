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
// #6646: the Name field no longer has to come first. While it is blank, the
// connection is named after its target — user@host, the serial port, the
// container — shown live as the placeholder and used on save. A typed name
// always wins and is never overwritten.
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
  type("ssh", "SSH", [text("host"), text("username")]),
  type("telnet", "Telnet", [text("host")]),
  type("serial", "Serial", [text("port")]),
  type("docker", "Docker", [text("containerMode"), text("existingContainer")]),
  type("wsl", "WSL", [text("distribution")]),
  type("rdp", "RDP", [text("host"), text("username")]),
  type("vnc", "VNC", [text("host")]),
  type("acme-mqtt", "MQTT (Acme)", [text("host")]),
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

async function fill(settings: Record<string, string>): Promise<void> {
  for (const [key, value] of Object.entries(settings)) {
    setInput(q(`field-${key}`) as HTMLInputElement, value);
  }
  await flush();
}

async function save(): Promise<SavedConnection> {
  act(() => (q("connection-editor-save") as HTMLButtonElement).click());
  await flush();
  expect(addConnection).toHaveBeenCalledTimes(1);
  return addConnection.mock.calls[0][0] as SavedConnection;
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
  // The WSL form rescans its distributions when shown (#9505).
  fakeBackend({
    ...CONNECTION_EDITOR_MOUNT,
    resolve_credential: () => null,
    rescan_connection_type: () => TYPES,
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("ConnectionEditor — derived name per type (#6646)", () => {
  const cases: Array<[string, Record<string, string>, string]> = [
    ["ssh", { host: "build.example.com", username: "ops" }, "ops@build.example.com"],
    ["telnet", { host: "switch-1" }, "switch-1"],
    ["serial", { port: "/dev/ttyUSB0" }, "/dev/ttyUSB0"],
    ["docker", { containerMode: "existing", existingContainer: "web-1" }, "web-1"],
    ["wsl", { distribution: "Ubuntu" }, "Ubuntu"],
    ["rdp", { host: "desk", username: "me" }, "desk"],
    ["vnc", { host: "kiosk" }, "kiosk"],
    ["acme-mqtt", { host: "broker" }, "MQTT (Acme)"],
  ];

  it.each(cases)("%s: shows and saves the derived name", async (typeId, settings, expected) => {
    renderEditor();
    await flush();
    await chooseType(typeId);
    await fill(settings);

    expect(nameInput().value).toBe("");
    expect(nameInput().placeholder).toBe(expected);
    expect((await save()).name).toBe(expected);
  });

  it("local: names a new local shell after its shell", async () => {
    renderEditor();
    await flush();
    expect(nameInput().placeholder).toBe("Zsh");
    expect((await save()).name).toBe("Zsh");
  });

  it("follows the target live while Name is blank", async () => {
    renderEditor();
    await flush();
    await chooseType("ssh");
    expect(nameInput().placeholder).toBe("SSH");
    await fill({ host: "db" });
    expect(nameInput().placeholder).toBe("db");
    await fill({ username: "root" });
    expect(nameInput().placeholder).toBe("root@db");
  });
});

describe("ConnectionEditor — a typed name wins (#6646)", () => {
  it("keeps the typed name when the target changes afterwards", async () => {
    renderEditor();
    await flush();
    await chooseType("ssh");
    setInput(nameInput(), "Build box");
    await fill({ host: "build.example.com", username: "ops" });

    expect(nameInput().value).toBe("Build box");
    expect((await save()).name).toBe("Build box");
  });

  it("numbers a derived name another connection in the folder already has", async () => {
    seedConnectionsRegion({
      connections: [
        {
          id: "db",
          name: "db",
          config: { type: "telnet", config: { host: "db" } },
          folderId: null,
        },
      ],
    });
    renderEditor();
    await flush();
    await chooseType("telnet");
    await fill({ host: "db" });

    expect(nameInput().placeholder).toBe("db 2");
    expect(q("connection-editor-name-error")).toBeNull();
    expect((await save()).name).toBe("db 2");
  });

  it("does not list a name as still needed when one is derived", async () => {
    renderEditor();
    await flush();
    await chooseType("ssh");
    // Nothing gates Save on these optional test fields, so nothing is needed.
    expect(q("connection-editor-still-needed")?.textContent ?? "").not.toContain("name");
  });
});
