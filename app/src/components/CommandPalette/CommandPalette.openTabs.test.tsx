/**
 * The palette's open tabs (#7930): an "Open tabs" part finds a session by name
 * in any panel or tab group and goes to it; a saved connection that already
 * has a tab goes to it, and Alt+Enter opens another session; "Go to tab…"
 * lists only the open tabs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { getActivePanelId, getActiveTabGroupId } from "@/store/layoutSelectors";
import { getActiveTab } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { seedTwoGroupLayout } from "@/test/openTabsLayout";
import { CONTEXT_COMMANDS } from "@/services/contextCommands";
import type { SavedConnection } from "@/types/connection";
import { CommandPalette } from "./CommandPalette";
import { clearPaletteRecents } from "./paletteRecents";
import {
  disconnected,
  flushSessionRegion,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import { PLUGIN_EXIT_HEADINGS } from "@/components/Terminal/pluginExitCopy";

const { connectSpy } = vi.hoisted(() => ({
  connectSpy: vi.fn((_connection: unknown) =>
    Promise.resolve({ status: "opened" as const, tabId: "tab-new", sessionId: null })
  ),
}));
vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: connectSpy }),
}));

function conn(id: string, name: string): SavedConnection {
  return {
    id,
    name,
    folderId: null,
    config: { type: "ssh", config: { host: `${id}.example.com`, authMethod: "agent" } },
  };
}

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function typeInto(value: string) {
  const input = q("command-palette-input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(key: string, init: KeyboardEventInit = {}) {
  act(() => {
    q("command-palette-input")!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, ...init })
    );
  });
}

/** The option keys of one labelled part of the list. */
function sectionKeys(section: string): (string | undefined)[] {
  return Array.from(
    document.querySelectorAll(
      `[data-testid="command-palette-section-${section}"] + [role="group"] [role="option"]`
    ),
    (el) => el.getAttribute("data-testid")?.replace("command-palette-item-", "")
  );
}

async function render() {
  await act(async () => root.render(React.createElement(CommandPalette)));
  await flushAsync();
}

setupConnectionsRegion();
const sessions = installSessionLifecycleHarness();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  clearPaletteRecents();
  useAppStore.setState({ ...useAppStore.getInitialState(), commandPaletteOpen: true });
  seedTwoGroupLayout();
  seedConnectionsRegion({
    connections: [conn("c-db", "Database"), conn("c-free", "Staging")],
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("CommandPalette — open tabs (#7930)", () => {
  it("lists every open tab under Open tabs, before the connections", async () => {
    await render();
    expect(sectionKeys("tabs")).toEqual(["tab:prod", "tab:logs", "tab:db", "tab:local"]);
    const labels = Array.from(document.querySelectorAll(".command-palette__section-label"), (el) =>
      el.textContent?.trim()
    );
    expect(labels.indexOf("Open tabs")).toBeLessThan(labels.indexOf("Connections"));
  });

  it("says where a tab is and shows its status mark", async () => {
    await render();
    const row = q("command-palette-item-tab:db")!;
    expect(row.textContent).toContain("prod-db");
    expect(row.textContent).toContain("Lab");
    expect(q("command-palette-tab-status-db")?.getAttribute("aria-label")).toBe("Connected");
    expect(q("command-palette-item-tab:logs")!.textContent).toContain("Main · Right panel");
  });

  it("names a crashed plugin's tab mark by its crash strip, as the tab strip does (#8288)", async () => {
    sessions.transport.setSession("db", {
      ...disconnected("unexpected"),
      pluginExit: {
        pluginId: "acme-modbus",
        pluginName: "Acme Modbus Terminal",
        kind: "notResponding",
        message: "plugin stopped answering",
      },
    });
    await render();
    await flushSessionRegion();
    const mark = q("command-palette-tab-status-db");
    expect(mark?.className).toContain("tab__state-dot--failed");
    expect(mark?.getAttribute("aria-label")).toBe(PLUGIN_EXIT_HEADINGS.notResponding);
  });

  it("goes to a tab in a hidden tab group by its title, without connecting", async () => {
    await render();
    typeInto("prod-db");
    press("Enter");
    await flushAsync();
    expect(getActiveTabGroupId()).toBe("g-lab");
    expect(getActiveTab(useAppStore.getState())?.id).toBe("db");
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it("goes to a tab in another panel", async () => {
    await render();
    typeInto("Logs");
    press("Enter");
    await flushAsync();
    expect(getActivePanelId()).toBe("p-right");
    expect(getActiveTab(useAppStore.getState())?.id).toBe("logs");
  });

  it("finds a tab by its connection's name", async () => {
    await render();
    typeInto("Database");
    expect(q("command-palette-item-tab:db")).not.toBeNull();
  });

  it("a connection with an open tab goes to it and says where", async () => {
    await render();
    const row = q("command-palette-item-connection:c-db")!;
    expect(row.textContent).toContain("Go to open tab · Lab");
    act(() => row.click());
    await flushAsync();
    expect(getActiveTab(useAppStore.getState())?.id).toBe("db");
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it("Alt+Enter on that connection opens another session", async () => {
    await render();
    typeInto("Database");
    const row = q("command-palette-item-connection:c-db")!;
    act(() => row.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })));
    expect(row.textContent).toContain("Alt+Enter");
    press("Enter", { altKey: true });
    await flushAsync();
    expect(connectSpy).toHaveBeenCalledWith(expect.objectContaining({ id: "c-db" }));
    expect(getActiveTabGroupId()).toBe("g-main");
  });

  it("Alt+click on that connection opens another session", async () => {
    await render();
    const row = q("command-palette-item-connection:c-db")!;
    act(() => row.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true })));
    await flushAsync();
    expect(connectSpy).toHaveBeenCalledWith(expect.objectContaining({ id: "c-db" }));
  });

  it("a connection with no open tab still connects", async () => {
    await render();
    act(() => q("command-palette-item-connection:c-free")!.click());
    await flushAsync();
    expect(connectSpy).toHaveBeenCalledWith(expect.objectContaining({ id: "c-free" }));
  });

  it("Go to tab… lists only the open tabs", async () => {
    await render();
    typeInto("go to tab");
    press("Enter");
    expect(q("command-palette-picker")?.textContent).toContain("Go to tab…");
    const keys = Array.from(document.querySelectorAll('[role="option"]'), (el) =>
      el.getAttribute("data-testid")?.replace("command-palette-item-", "")
    );
    expect(keys).toEqual(["tab:prod", "tab:logs", "tab:db", "tab:local"]);
  });

  it("the Go to tab command opens the palette on the open tabs", async () => {
    useAppStore.setState({ commandPaletteOpen: false });
    await render();
    await act(async () => CONTEXT_COMMANDS["go-to-tab"].run());
    await flushAsync();
    expect(useAppStore.getState().commandPaletteOpen).toBe(true);
    expect(q("command-palette-picker")?.textContent).toContain("Go to tab…");
  });
});

describe("CommandPalette — Go to tab… keys and order (#8733)", () => {
  const picker = () => q("command-palette-picker");
  const activeKey = () =>
    document
      .querySelector('[role="option"][aria-selected="true"]')
      ?.getAttribute("data-testid")
      ?.replace("command-palette-item-", "");

  async function enterGoToTab() {
    await render();
    typeInto("go to tab");
    press("Enter");
    expect(picker()?.textContent).toContain("Go to tab…");
  }

  it("Esc in a picker entered from the root list goes back to it", async () => {
    await enterGoToTab();
    expect(q("command-palette-picker-key")?.textContent).toBe("Esc");
    // Cancelable, as a real key press is: going back cancels the close.
    press("Escape", { cancelable: true });
    expect(picker()).toBeNull();
    expect(useAppStore.getState().commandPaletteOpen).toBe(true);
    expect((q("command-palette-input") as HTMLInputElement).value).toBe("");
    // Esc at the root list closes the palette.
    press("Escape", { cancelable: true });
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("Esc closes a palette that opened on the picker", async () => {
    useAppStore.setState({ commandPaletteOpen: false });
    await render();
    act(() => useAppStore.getState().openGoToTab());
    await flushAsync();
    expect(picker()?.textContent).toContain("Go to tab…");
    expect(q("command-palette-picker-key")).toBeNull();
    press("Escape", { cancelable: true });
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("ranks the current tab after an equally good other tab, and highlights that one", async () => {
    await enterGoToTab();
    // "Local shell" is the tab the user is on; "Logs" starts with "lo" too.
    typeInto("lo");
    const keys = Array.from(document.querySelectorAll('[role="option"]'), (el) =>
      el.getAttribute("data-testid")?.replace("command-palette-item-", "")
    );
    expect(keys).toEqual(["tab:logs", "tab:local"]);
    expect(activeKey()).toBe("tab:logs");
    press("Enter");
    await flushAsync();
    expect(getActiveTab(useAppStore.getState())?.id).toBe("logs");
  });

  it("starts on another tab when only the current tab matches best", async () => {
    await enterGoToTab();
    // The current tab starts with it; Logs only contains the letters in order.
    typeInto("ls");
    const first = document.querySelector('[role="option"]')?.getAttribute("data-testid");
    expect(first).toBe("command-palette-item-tab:local");
    expect(activeKey()).not.toBe("tab:local");
  });
});
