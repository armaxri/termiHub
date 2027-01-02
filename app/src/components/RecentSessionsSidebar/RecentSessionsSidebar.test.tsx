import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { chooseMenuItem, expectOneRowMenu, openMoreMenu, pressOnRow } from "@/test/rowMenuContract";
import { flushAsync } from "@/test/flushAsync";
import { openMenu } from "@/test/automationRowMenu";
import { createRoot, Root } from "react-dom/client";
import { RecentSessionsSidebar } from "./RecentSessionsSidebar";
import { useQuickConnectRequest } from "./quickConnectRequest";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { clearOverrides, getActionAccelerator, setOverride } from "@/services/keybindings";
import { actionTitle } from "@/services/actionLabel";
import type { SessionHistoryEntry } from "@/types/sessionHistory";
import type { SavedConnection } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/services/api";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));

const { writeClipboard, toastSuccess, toastError, toastInfo } = vi.hoisted(() => ({
  writeClipboard: vi.fn().mockResolvedValue(undefined),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: (...args: unknown[]) => writeClipboard(...args),
}));

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: { ...actual.toast, success: toastSuccess, error: toastError, info: toastInfo },
  };
});

import { useAppStore } from "@/store/appStore";
import { flushPendingDeletes } from "@/utils/undoableDelete";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { __trustAllSavedConnectionsForTest } from "@/services/savedConnectionTrust";

// The connect flow under test, not the check of changed connections (#6065).
__trustAllSavedConnectionsForTest(true);

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function type(testId: string, value: string) {
  const input = query(testId) as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const entries: SessionHistoryEntry[] = [
  {
    dedupKey: "ssh:admin@prod:22",
    title: "admin@prod",
    connectionType: "ssh",
    config: { type: "ssh", config: { host: "prod", username: "admin", port: 22 } },
    firstUsed: 1000,
    lastUsed: 5000,
    useCount: 3,
    pinned: true,
    promoted: false,
  },
  {
    dedupKey: "serial:/dev/ttyUSB0:115200",
    title: "/dev/ttyUSB0",
    connectionType: "serial",
    config: { type: "serial", config: { device: "/dev/ttyUSB0", baudRate: 115200 } },
    firstUsed: 100,
    lastUsed: 200,
    useCount: 1,
    pinned: false,
    promoted: false,
  },
];

const addTab = vi.fn();
const splitPanel = vi.fn();
const pinHistoryEntry = vi.fn().mockResolvedValue(undefined);
const removeHistoryEntry = vi.fn().mockResolvedValue(undefined);
const clearSessionHistory = vi.fn().mockResolvedValue(undefined);
const openConnectionEditorTab = vi.fn();

setupConnectionsRegion();
setupSettingsRegion();
setupAgentsRegion();

const savedConnection: SavedConnection = {
  id: "conn-1",
  name: "Web server",
  folderId: null,
  config: { type: "ssh", config: { host: "web.example.com", port: 22, username: "deploy" } },
};

const agentDefinition: AgentDefinitionInfo = {
  id: "def-1",
  name: "Build Shell",
  sessionType: "shell",
  config: {},
  persistent: true,
  folderId: null,
};

describe("RecentSessionsSidebar", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    seedConnectionsRegion({ folders: [] });
    useAppStore.setState({
      sessionHistory: [],
      connectionTypes: [],
      addTab,
      splitPanel,
      requestPassword: vi.fn(),
      pinHistoryEntry,
      removeHistoryEntry,
      clearSessionHistory,
      markHistoryPromoted: vi.fn().mockResolvedValue(undefined),
      addConnection: vi.fn(),
      openConnectionEditorTab,
    });
    seedSettings({ defaultUser: "root" });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render() {
    await act(async () => root.render(withTooltip(<RecentSessionsSidebar />)));
    await flushAsync();
  }

  it("shows the empty state when there is no history", async () => {
    await render();
    expect(query("recent-sessions-empty")).not.toBeNull();
    expect(query("recent-sessions-list")).toBeNull();
  });

  describe("the empty state's first step (#9988)", () => {
    it("offers Quick connect while nothing is saved, never Show connections", async () => {
      await render();
      const primary = query("recent-sessions-empty-quick-connect");
      expect(primary?.textContent).toContain("Quick connect…");
      expect(query("recent-sessions-empty-show-connections")).toBeNull();
      // New connection is the other way in.
      expect(query("recent-sessions-empty-new-connection")?.textContent).toContain(
        "New connection"
      );
    });

    it("opens the header's quick-connect field, focused, from the empty state", async () => {
      await render();
      act(() => (query("recent-sessions-empty-quick-connect") as HTMLButtonElement).click());
      const field = query("quick-connect-input") as HTMLInputElement;
      expect(field).not.toBeNull();
      expect(field.closest(".sidebar-toolbar")).not.toBeNull();
      expect(document.activeElement).toBe(field);
    });

    it("opens the quick-connect field, focused, when the command asks (#10100)", async () => {
      await render();
      expect(query("quick-connect-input")).toBeNull();
      act(() => useQuickConnectRequest.getState().request());
      await flushAsync();
      const field = query("quick-connect-input") as HTMLInputElement;
      expect(field).not.toBeNull();
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
      });
      expect(document.activeElement).toBe(field);
      // The request is taken once.
      expect(useQuickConnectRequest.getState().requested).toBe(false);
    });

    it("opens the new-connection editor from its secondary button", async () => {
      await render();
      act(() => (query("recent-sessions-empty-new-connection") as HTMLButtonElement).click());
      expect(openConnectionEditorTab).toHaveBeenCalledWith("new");
    });

    it("keeps Show connections while a local connection is saved", async () => {
      seedConnectionsRegion({ connections: [savedConnection] });
      await render();
      expect(query("recent-sessions-empty-show-connections")).not.toBeNull();
      expect(query("recent-sessions-empty-quick-connect")).toBeNull();
      expect(query("recent-sessions-empty-new-connection")).toBeNull();
    });

    it("keeps Show connections while an agent holds a saved connection", async () => {
      seedAgentsRegion({ agentDefinitions: { "agent-1": [agentDefinition] } });
      await render();
      expect(query("recent-sessions-empty-show-connections")).not.toBeNull();
      expect(query("recent-sessions-empty-quick-connect")).toBeNull();
    });
  });

  it("shows the key bound to Show connections on the empty state's button (#9792)", async () => {
    seedConnectionsRegion({ connections: [savedConnection] });
    setOverride("show-view-connections", { key: "k", ctrl: true, alt: true, shift: true });
    try {
      await render();
      const button = query("recent-sessions-empty-show-connections");
      expect(button?.textContent).toContain("Show connections");
      expect(tooltipOf(button)).toBe(actionTitle("show-view-connections"));
      expect(tooltipOf(button)).toContain(getActionAccelerator("show-view-connections")!);
    } finally {
      clearOverrides();
    }
  });

  it("adds no tooltip to Show connections while no key is bound (#9792)", async () => {
    seedConnectionsRegion({ connections: [savedConnection] });
    clearOverrides();
    await render();
    expect(tooltipOf(query("recent-sessions-empty-show-connections"))).toBeNull();
  });

  it("renders a row per history entry", async () => {
    useAppStore.setState({ sessionHistory: entries });
    await render();
    expect(query("recent-sessions-list")).not.toBeNull();
    expect(query("recent-session-ssh:admin@prod:22")).not.toBeNull();
    expect(query("recent-session-serial:/dev/ttyUSB0:115200")).not.toBeNull();
    expect(query("recent-session-name-ssh:admin@prod:22")?.textContent).toBe("admin@prod");
  });

  it("filters the list by the search query", async () => {
    useAppStore.setState({ sessionHistory: entries });
    await render();
    type("recent-sessions-search", "ttyusb");
    expect(query("recent-session-serial:/dev/ttyUSB0:115200")).not.toBeNull();
    expect(query("recent-session-ssh:admin@prod:22")).toBeNull();
  });

  it("says why and how many matched, as every sidebar search (#8570)", async () => {
    useAppStore.setState({ sessionHistory: entries });
    await render();
    const serial = "serial:/dev/ttyUSB0:115200";
    expect(query("recent-sessions-search-count")?.textContent).toBe("");
    // The name matched: no second line.
    type("recent-sessions-search", "ttyusb");
    expect(query("recent-sessions-search-count")?.textContent).toBe("1 match");
    expect(query(`search-hit-recent-session-${serial}`)).toBeNull();
    // A hidden field matched: it shows under the name, its match marked.
    type("recent-sessions-search", "115200");
    const line = query(`search-hit-recent-session-${serial}`);
    expect(line?.textContent).toBe(serial);
    expect(line?.querySelector("mark.search-match")?.textContent).toBe("115200");
    expect(query(`recent-session-${serial}`)?.className).toContain(
      "connection-tree__item--described"
    );
  });

  it("shows a no-results state when nothing matches", async () => {
    useAppStore.setState({ sessionHistory: entries });
    await render();
    type("recent-sessions-search", "nonexistent");
    expect(query("recent-sessions-no-results")).not.toBeNull();
  });

  function openQuickConnect() {
    act(() => (query("recent-sessions-quick-connect") as HTMLButtonElement).click());
  }

  function press(testId: string, key: string) {
    act(() => {
      query(testId)!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  }

  describe("quick connect in the toolbar (#8179)", () => {
    it("is the toolbar's first action; its field is not shown at rest", async () => {
      useAppStore.setState({ sessionHistory: entries });
      await render();
      const action = query("recent-sessions-quick-connect");
      expect(action?.textContent).toContain("Quick connect…");
      expect(query("quick-connect-input")).toBeNull();
      // The one search is the only field outside the toolbar.
      const fields = Array.from(container.querySelectorAll("input"));
      expect(fields.map((f) => f.getAttribute("data-testid"))).toEqual(["recent-sessions-search"]);
    });

    it("opens its field in the toolbar strip, focused, reading unlike the search", async () => {
      useAppStore.setState({ sessionHistory: entries });
      await render();
      openQuickConnect();
      const field = query("quick-connect-input") as HTMLInputElement;
      expect(field.closest(".sidebar-toolbar")).not.toBeNull();
      expect(document.activeElement).toBe(field);
      expect(query("recent-sessions-quick-connect")).toBeNull();
      const search = query("recent-sessions-search") as HTMLInputElement;
      expect(search.closest(".sidebar-toolbar")).toBeNull();
      expect(field.placeholder).not.toBe(search.placeholder);
      expect(field.getAttribute("aria-label")).toBe("Quick connect");
    });

    it("Enter in the search never connects", async () => {
      useAppStore.setState({ sessionHistory: entries });
      await render();
      type("recent-sessions-search", "me@example.com");
      press("recent-sessions-search", "Enter");
      expect(addTab).not.toHaveBeenCalled();
    });

    it("Escape on the empty field closes it and focuses the action again", async () => {
      await render();
      openQuickConnect();
      press("quick-connect-input", "Escape");
      expect(query("quick-connect-input")).toBeNull();
      expect(document.activeElement).toBe(query("recent-sessions-quick-connect"));
    });

    it("the first Escape clears typed text and keeps the field open", async () => {
      await render();
      openQuickConnect();
      type("quick-connect-input", "me@host");
      press("quick-connect-input", "Escape");
      expect((query("quick-connect-input") as HTMLInputElement).value).toBe("");
    });

    it("closes the field once it connected", async () => {
      await render();
      openQuickConnect();
      type("quick-connect-input", "me@example.com");
      press("quick-connect-input", "Enter");
      // SSH key auth checks the key before the tab opens (#9356).
      await vi.waitFor(() => expect(addTab).toHaveBeenCalledTimes(1));
      expect(query("quick-connect-input")).toBeNull();
      expect(query("recent-sessions-quick-connect")).not.toBeNull();
    });
  });

  it("opens an SSH tab from the quick-connect field", async () => {
    await render();
    openQuickConnect();
    type("quick-connect-input", "me@example.com:2200");
    act(() => (query("quick-connect-submit") as HTMLButtonElement).click());
    // SSH key auth checks the key before the tab opens (#9356).
    await vi.waitFor(() => expect(addTab).toHaveBeenCalledTimes(1));
    const [, connType, config] = addTab.mock.calls[0];
    expect(connType).toBe("ssh");
    expect(config).toMatchObject({
      type: "ssh",
      config: { host: "example.com", port: 2200, username: "me", authMethod: "key" },
    });
  });

  it("shows the reason under the field for an invalid quick-connect entry", async () => {
    await render();
    openQuickConnect();
    type("quick-connect-input", "user@");
    act(() => (query("quick-connect-submit") as HTMLButtonElement).click());
    await flushAsync();
    expect(addTab).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(query("quick-connect-error")).not.toBeNull();
    // Its own full-width row under the strip's field and "…" (#10255).
    expect(query("quick-connect-error")?.parentElement?.className).toBe("ui-toolbar__below");
  });

  it("reconnects on the row Connect action", async () => {
    useAppStore.setState({ sessionHistory: entries });
    await render();
    act(() => (query("recent-session-connect-ssh:admin@prod:22") as HTMLButtonElement).click());
    expect(addTab).toHaveBeenCalledTimes(1);
    expect(addTab.mock.calls[0][1]).toBe("ssh");
  });

  it("opens the session in a new panel from the context menu", async () => {
    useAppStore.setState({ sessionHistory: entries });
    await render();

    // Open the row's context menu, then invoke "Connect in new panel".
    const row = query("recent-session-serial:/dev/ttyUSB0:115200")!;
    act(() => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const item = query("recent-session-menu-connect-new-panel-serial:/dev/ttyUSB0:115200");
    expect(item).not.toBeNull();

    act(() => {
      item!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Splits into a new panel first, then opens the session there.
    expect(splitPanel).toHaveBeenCalledTimes(1);
    expect(addTab).toHaveBeenCalledTimes(1);
    expect(addTab.mock.calls[0][1]).toBe("serial");
  });

  it("opens the same row menu by right-click, … and Shift+F10 (#7908)", async () => {
    useAppStore.setState({ sessionHistory: entries });
    await render();
    const items = expectOneRowMenu(query("recent-session-ssh:admin@prod:22")!);
    expect(items[items.length - 1]).toMatch(/^Remove from history/);
  });

  it("toggles pin via the row action", async () => {
    useAppStore.setState({ sessionHistory: entries });
    await render();
    // The pinned SSH row's action unpins it.
    openMoreMenu(query("recent-session-ssh:admin@prod:22")!);
    chooseMenuItem("recent-session-menu-pin-ssh:admin@prod:22");
    expect(pinHistoryEntry).toHaveBeenCalledWith("ssh:admin@prod:22", false);
  });

  it("saves as a connection in the real editor, prefilled from the entry (#10235)", async () => {
    const keyed: SessionHistoryEntry = {
      ...entries[0],
      config: {
        type: "ssh",
        config: {
          host: "prod",
          username: "admin",
          port: 2222,
          authMethod: "key",
          keyPath: "~/.ssh/id_prod",
        },
      },
    };
    useAppStore.setState({ sessionHistory: [keyed, entries[1]] });
    await render();
    openMoreMenu(query("recent-session-ssh:admin@prod:22")!);
    chooseMenuItem("recent-session-menu-save-ssh:admin@prod:22");
    // No second, hand-built form: the connection editor opens instead.
    expect(query("save-as-connection-dialog")).toBeNull();
    expect(openConnectionEditorTab).toHaveBeenCalledWith("new", null, undefined, {
      type: "ssh",
      config: {
        host: "prod",
        username: "admin",
        port: 2222,
        authMethod: "key",
        keyPath: "~/.ssh/id_prod",
      },
      promotes: "ssh:admin@prod:22",
    });
  });

  it("removes an entry via the row action without asking, with Undo (#5859, #7909)", async () => {
    useAppStore.setState({ sessionHistory: entries });
    await render();
    const row = "recent-session-serial:/dev/ttyUSB0:115200";
    openMoreMenu(query(row)!);
    chooseMenuItem("recent-session-menu-remove-serial:/dev/ttyUSB0:115200");
    expect(query("confirm-delete-dialog")).toBeNull();
    expect(query(row)).toBeNull();
    expect(toastInfo).toHaveBeenCalledWith(
      "Removed “/dev/ttyUSB0” from history",
      expect.objectContaining({ testId: "history-remove-undo-toast" })
    );
    await act(() => flushPendingDeletes());
    expect(removeHistoryEntry).toHaveBeenCalledWith("serial:/dev/ttyUSB0:115200");
  });

  it("Undo brings a removed entry back (#7909)", async () => {
    useAppStore.setState({ sessionHistory: entries });
    await render();
    const row = "recent-session-serial:/dev/ttyUSB0:115200";
    pressOnRow(query(row)!, "Delete");
    const [, opts] = toastInfo.mock.calls[toastInfo.mock.calls.length - 1] as [
      string,
      { action: { onClick(): void } },
    ];
    act(() => opts.action.onClick());
    expect(query(row)).not.toBeNull();
    await act(() => flushPendingDeletes());
    expect(removeHistoryEntry).not.toHaveBeenCalled();
  });
  it("keeps Clear history… in the toolbar's one '…', after Quick connect… (#8160, #8179)", async () => {
    useAppStore.setState({ sessionHistory: entries });
    await render();
    const toolbar = container.querySelector<HTMLElement>(".sidebar-toolbar")!;
    const buttons = Array.from(toolbar.querySelectorAll("button")).filter(
      (b) => !b.closest(".ui-toolbar__measure")
    );
    expect(buttons.map((b) => b.getAttribute("data-testid"))).toEqual([
      "recent-sessions-quick-connect",
      "recent-sessions-toolbar-overflow",
    ]);
    expect(buttons[1].getAttribute("aria-label")).toBe("More recent session actions");
    openMenu("recent-sessions-toolbar-overflow");
    const clear = query("recent-sessions-clear")!;
    expect(clear.getAttribute("role")).toBe("menuitem");
    expect(clear.textContent).toBe("Clear history…");
    expect(clear.className).toContain("ui-menu__item--danger");
    expect(clear.hasAttribute("data-disabled")).toBe(false);
  });

  it("disables Clear history… when there is no history (#8160)", async () => {
    useAppStore.setState({ sessionHistory: [] });
    await render();
    openMenu("recent-sessions-toolbar-overflow");
    expect(query("recent-sessions-clear")!.hasAttribute("data-disabled")).toBe(true);
  });

  it("asks with the shared confirm before clearing, naming the pinned entries (#6810)", async () => {
    useAppStore.setState({ sessionHistory: entries });
    await render();
    openMenu("recent-sessions-toolbar-overflow");
    act(() => (query("recent-sessions-clear") as HTMLElement).click());
    const confirm = document.querySelector<HTMLButtonElement>(
      '[data-testid="clear-session-history-confirm"]'
    );
    expect(confirm?.closest('[role="alertdialog"]')?.textContent).toContain(
      "Remove all 2 recorded sessions, including 1 pinned? This cannot be undone."
    );
    expect(clearSessionHistory).not.toHaveBeenCalled();

    act(() =>
      document
        .querySelector<HTMLButtonElement>('[data-testid="clear-session-history-cancel"]')!
        .click()
    );
    expect(clearSessionHistory).not.toHaveBeenCalled();

    openMenu("recent-sessions-toolbar-overflow");
    act(() => (query("recent-sessions-clear") as HTMLElement).click());
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[data-testid="clear-session-history-confirm"]')!
        .click()
    );
    expect(clearSessionHistory).toHaveBeenCalledTimes(1);
  });
});
