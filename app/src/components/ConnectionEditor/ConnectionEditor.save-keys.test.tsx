/**
 * The connection editor's save keys (#10056, #10061): Enter in a jump-host hop
 * field runs the primary action as it does from every other field, the typed
 * hop Host is split first, and Cmd/Ctrl+S runs Save (never Save and connect)
 * from any field. A refused Save gives the same feedback as a click.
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
import { tooltipOf } from "@/test/tooltip";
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

const SSH_SCHEMA_FIELDS = [
  { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
  { key: "port", label: "Port", fieldType: { type: "port" }, required: true, default: 22 },
  { key: "username", label: "Username", fieldType: { type: "text" }, required: false },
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
] as const;

const SSH_TYPE = {
  typeId: "ssh",
  displayName: "SSH",
  icon: "terminal",
  schema: {
    groups: [
      { key: "connection", label: "Connection", fields: SSH_SCHEMA_FIELDS.slice(0, 2) },
      { key: "authentication", label: "Authentication", fields: SSH_SCHEMA_FIELDS.slice(2) },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
} as unknown as ConnectionTypeInfo;

const BASTION: SavedConnection = {
  id: "Servers/Bastion",
  name: "Bastion",
  config: {
    type: "ssh",
    config: { host: "bastion.corp", port: 22, username: "ops", authMethod: "key" },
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
          tabId="tab-test-cred"
          meta={{ connectionId, folderId: null }}
          isVisible={true}
        />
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

async function flush() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function commandCalls(cmd: string) {
  return mockedInvoke.mock.calls.filter((c) => c[0] === cmd);
}

function mockBackend(stored: { fields?: string[]; hops?: string[] } | null) {
  mockedInvoke.mockImplementation((cmd) => {
    if (cmd === "list_stored_field_secret_keys") {
      return Promise.resolve(
        stored ? { fields: stored.fields ?? [], hops: stored.hops ?? [] } : null
      );
    }
    if (cmd === "save_connection") return Promise.resolve("saved-id");
    return Promise.resolve(undefined);
  });
}

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function savedConnectionSettings(): Record<string, unknown> {
  const calls = commandCalls("save_connection");
  expect(calls).toHaveLength(1);
  return (calls[0][1] as { connection: SavedConnection }).connection.config.config;
}

const GATEWAY: SavedConnection = {
  id: "Servers/Behind gateway",
  name: "Behind gateway",
  config: {
    type: "ssh",
    config: {
      host: "db.internal",
      port: 22,
      username: "arne",
      authMethod: "key",
      proxyJump: [{ host: "gw.corp", port: 22, username: "ops", authMethod: "key" }],
    },
  },
  folderId: null,
};

const LOCAL_TYPE = {
  typeId: "local",
  displayName: "Local shell",
  icon: "terminal",
  schema: { groups: [] },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
} as unknown as ConnectionTypeInfo;

/** Press a key in `testId`'s field the way a user does: focused, then keydown. */
function press(testId: string, init: KeyboardEventInit): KeyboardEvent {
  const el = query(testId)!;
  act(() => el.focus());
  const ev = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    el.dispatchEvent(ev);
  });
  return ev;
}

const CTRL_S: KeyboardEventInit = { key: "s", code: "KeyS", ctrlKey: true };

/** Count native clicks on a footer button. */
function countClicks(testId: string): () => number {
  let clicks = 0;
  query(testId)!.addEventListener("click", () => clicks++);
  return () => clicks;
}

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");

describe("ConnectionEditor save keys (#10056, #10061)", () => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, "userAgent", {
      configurable: true,
      get: () => "Mozilla/5.0 (X11; Linux x86_64)",
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [LOCAL_TYPE, SSH_TYPE],
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    seedConnectionsRegion({ connections: [BASTION, GATEWAY] });
    vi.clearAllMocks();
    mockBackend(null);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    if (originalUserAgent) Object.defineProperty(window.navigator, "userAgent", originalUserAgent);
  });

  describe("Enter in a jump-host hop field (#10056)", () => {
    it.each(["jump-host-host-0", "jump-host-username-0", "jump-host-port-0"])(
      "Enter in %s saves, as from the target's fields",
      async (field) => {
        render(GATEWAY.id);
        await flush();
        expect(press(field, { key: "Enter" }).defaultPrevented).toBe(true);
        await flush();
        expect(commandCalls("save_connection")).toHaveLength(1);
      }
    );

    it("splits a typed user@host:port in the hop Host before Enter saves", async () => {
      render(GATEWAY.id);
      await flush();
      setInput('[data-testid="jump-host-username-0"]', "");
      setInput('[data-testid="jump-host-host-0"]', "ops@bastion:2222");
      press("jump-host-host-0", { key: "Enter" });
      await flush();
      const hops = savedConnectionSettings().proxyJump as Record<string, unknown>[];
      expect(hops[0]).toMatchObject({ host: "bastion", port: 2222, username: "ops" });
    });

    it("with a blank hop username, Enter does not save and names the hop field", async () => {
      render(GATEWAY.id);
      await flush();
      setInput('[data-testid="jump-host-username-0"]', "");
      await flush();
      press("jump-host-host-0", { key: "Enter" });
      await flush();
      expect(commandCalls("save_connection")).toHaveLength(0);
      const link = container.querySelector(
        '[data-testid="connection-editor-blocked"] [data-testid="connection-editor-still-needed-jump-host-username-0"]'
      );
      expect(link?.textContent).toBe("jump host username");
    });
  });

  describe("Cmd/Ctrl+S runs Save (#10061)", () => {
    it("saves from a hop field", async () => {
      render(GATEWAY.id);
      await flush();
      expect(press("jump-host-username-0", CTRL_S).defaultPrevented).toBe(true);
      await flush();
      expect(commandCalls("save_connection")).toHaveLength(1);
    });

    it("runs Save, not the primary Save and connect, for a new connection", async () => {
      render("new");
      await flush();
      const saves = countClicks("connection-editor-save");
      const connects = countClicks("connection-editor-save-connect");
      press("connection-editor-name-input", CTRL_S);
      await flush();
      expect(saves()).toBe(1);
      expect(connects()).toBe(0);
    });

    it("is a no-op with the click's feedback while Save is refused", async () => {
      render(GATEWAY.id);
      await flush();
      setInput('[data-testid="jump-host-username-0"]', "");
      await flush();
      const saves = countClicks("connection-editor-save");
      press("jump-host-host-0", CTRL_S);
      await flush();
      expect(saves()).toBe(1);
      expect(commandCalls("save_connection")).toHaveLength(0);
      expect(query("connection-editor-blocked")?.textContent).toContain("jump host username");
    });

    it("shows the key on the Save button's tooltip", async () => {
      render(GATEWAY.id);
      await flush();
      expect(tooltipOf(query("connection-editor-save"))).toBe("Save (Ctrl+S)");
    });
  });
});
