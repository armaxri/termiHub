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
// #9446: changing Type used to replace the form with the new type's defaults,
// so host, user, port, auth and the jump chain were lost, and switching back
// restored nothing. The shared fields now carry over, each type keeps its
// draft, and editing a saved connection names what the new type drops.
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

function field(
  key: string,
  label: string,
  fieldType: SettingsField["fieldType"],
  defaultValue?: unknown
): SettingsField {
  return {
    key,
    label,
    fieldType,
    required: false,
    ...(defaultValue !== undefined ? { default: defaultValue } : {}),
  };
}

const host = field("host", "Host", { type: "text" });
const username = field("username", "Username", { type: "text" });
const password = field("password", "Password", { type: "password" });
const port = (n: number) => field("port", "Port", { type: "number" }, n);

function type(typeId: string, displayName: string, fields: SettingsField[]): ConnectionTypeInfo {
  return {
    typeId,
    displayName,
    icon: typeId,
    schema: { groups: [{ key: `${typeId}-connection`, label: "Connection", fields }] },
    capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
  };
}

const TYPES: ConnectionTypeInfo[] = [
  type("local", "Local shell", [field("shell", "Shell", { type: "text" }, "zsh")]),
  type("ssh", "SSH", [
    host,
    port(22),
    username,
    password,
    field("keyPath", "Key path", { type: "text" }),
    field("enableX11Forwarding", "X11 forwarding", { type: "boolean" }, false),
  ]),
  type("telnet", "Telnet", [host, port(23), username]),
  type("vnc", "VNC", [host, port(5900), password]),
];

const HOP = { host: "bastion", port: 22, username: "jump" };

let container: HTMLDivElement;
let root: Root;
let addConnection: ReturnType<typeof vi.fn<(c: SavedConnection) => Promise<string | null>>>;
let updateConnection: ReturnType<typeof vi.fn<(c: SavedConnection) => Promise<string | null>>>;

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function input(key: string): HTMLInputElement {
  const el = q(`field-${key}`);
  if (!el) throw new Error(`field ${key} not found`);
  return el as HTMLInputElement;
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
          tabId="tab-type-change"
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
  for (const [key, value] of Object.entries(settings)) setInput(input(key), value);
  await flush();
}

async function save(spy: typeof addConnection): Promise<SavedConnection> {
  act(() => (q("connection-editor-save") as HTMLButtonElement).click());
  await flush();
  expect(spy).toHaveBeenCalledTimes(1);
  return spy.mock.calls[0][0] as SavedConnection;
}

function seedSaved(config: Record<string, unknown>): void {
  seedConnectionsRegion({
    connections: [
      { id: "conn-1", name: "Build box", config: { type: "ssh", config }, folderId: null },
    ],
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
  updateConnection = vi.fn((c: SavedConnection) => Promise.resolve<string | null>(c.id));
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    connectionTypes: TYPES,
    credentialStoreStatus: { mode: "none", status: "unlocked" },
    addConnection,
    updateConnection,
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

describe("ConnectionEditor — a type change keeps the shared fields (#9446)", () => {
  it("SSH → Telnet keeps host and username and moves the default port", async () => {
    renderEditor();
    await flush();
    await chooseType("ssh");
    await fill({ host: "switch-1", username: "ops" });
    await chooseType("telnet");

    expect(input("host").value).toBe("switch-1");
    expect(input("username").value).toBe("ops");
    expect(input("port").value).toBe("23");
    const saved = await save(addConnection);
    expect(saved.config).toEqual({
      type: "telnet",
      config: expect.objectContaining({ host: "switch-1", username: "ops", port: 23 }),
    });
  });

  it("keeps a port the user typed", async () => {
    renderEditor();
    await flush();
    await chooseType("ssh");
    await fill({ host: "switch-1", port: "2323" });
    await chooseType("telnet");

    expect(input("port").value).toBe("2323");
  });

  it("does not carry a typed password into another type's field", async () => {
    renderEditor();
    await flush();
    await chooseType("ssh");
    await fill({ host: "desk", password: "s3cret" });
    await chooseType("vnc");

    expect(input("host").value).toBe("desk");
    expect(input("password").value).toBe("");
  });

  it("SSH → VNC → SSH restores the key path and the typed password", async () => {
    renderEditor();
    await flush();
    await chooseType("ssh");
    await fill({ host: "desk", keyPath: "~/.ssh/id_work", password: "s3cret" });
    await chooseType("vnc");
    expect(q("field-keyPath")).toBeNull();
    await chooseType("ssh");

    expect(input("host").value).toBe("desk");
    expect(input("keyPath").value).toBe("~/.ssh/id_work");
    expect(input("password").value).toBe("s3cret");
  });

  it("switching back keeps what was edited in the other type", async () => {
    renderEditor();
    await flush();
    await chooseType("ssh");
    await fill({ host: "old-host", keyPath: "~/.ssh/id_work" });
    await chooseType("telnet");
    await fill({ host: "new-host" });
    await chooseType("ssh");

    expect(input("host").value).toBe("new-host");
    expect(input("keyPath").value).toBe("~/.ssh/id_work");
  });

  it("SSH → Telnet keeps the jump chain of a saved connection", async () => {
    seedSaved({ host: "switch-1", port: 22, username: "ops", proxyJump: [HOP] });
    renderEditor("conn-1");
    await flush();
    await chooseType("telnet");

    const saved = await save(updateConnection);
    expect(saved.config.type).toBe("telnet");
    expect(saved.config.config).toEqual(
      expect.objectContaining({ host: "switch-1", username: "ops", port: 23, proxyJump: [HOP] })
    );
  });
});

describe("ConnectionEditor — editing names what the new type drops (#9446)", () => {
  it("lists the saved values the new type has no field for, and clears on switching back", async () => {
    seedSaved({ host: "desk", port: 22, keyPath: "~/.ssh/id_work", enableX11Forwarding: true });
    renderEditor("conn-1");
    await flush();
    expect(q("connection-editor-type-drop-note")).toBeNull();

    await chooseType("vnc");
    expect(q("connection-editor-type-drop-note")?.textContent).toBe(
      "Key path and X11 forwarding don't apply to VNC and won't be saved."
    );

    await chooseType("ssh");
    expect(q("connection-editor-type-drop-note")).toBeNull();
  });

  it("names the jump hosts for a type without a route, and nothing when all fits", async () => {
    useAppStore.setState({
      connectionTypes: [
        ...TYPES,
        type("serial", "Serial", [field("port", "Port", { type: "text" })]),
      ],
    });
    seedSaved({ host: "switch-1", port: 22, username: "ops", proxyJump: [HOP] });
    renderEditor("conn-1");
    await flush();

    await chooseType("telnet");
    expect(q("connection-editor-type-drop-note")).toBeNull();

    await chooseType("serial");
    expect(q("connection-editor-type-drop-note")?.textContent).toBe(
      "Host, Username and Jump hosts don't apply to Serial and won't be saved."
    );
  });

  it("says nothing for a new connection", async () => {
    renderEditor();
    await flush();
    await chooseType("ssh");
    await fill({ host: "desk", keyPath: "~/.ssh/id_work" });
    await chooseType("vnc");

    expect(q("connection-editor-type-drop-note")).toBeNull();
  });
});
