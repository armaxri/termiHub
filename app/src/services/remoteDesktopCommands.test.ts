/**
 * The remote desktop toolbar's actions as app commands (#9545): listed in the
 * palette while a remote desktop tab is active, unbound, run through the
 * tab's registered toolbar, matched as bound keys before the canvas forwards
 * them, and documented.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  REMOTE_DESKTOP_COMMAND_ACTIONS,
  handleRemoteDesktopShortcut,
} from "./remoteDesktopCommands";
import {
  registerPaneSessionControls,
  type RemoteDesktopToolbarActions,
} from "./paneSessionControls";
import { buildCommands } from "./commands";
import { CONTEXT_COMMANDS } from "./contextCommands";
import { DEFAULT_BINDINGS, clearOverrides, findMatchingAction, setOverride } from "./keybindings";
import { commandIcon, DEFAULT_COMMAND_ICON } from "./commandIcons";
import { useAppStore } from "@/store/appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";
import type { KeyCombo } from "@/types/keybindings";
import type { TabContentType } from "@/types/terminal";

const DOCS = resolve(__dirname, "..", "..", "..", "docs", "keyboard-shortcuts.md");
const IDS: readonly string[] = REMOTE_DESKTOP_COMMAND_ACTIONS;

/** Add a tab of `contentType` and make it the active tab. */
function addActiveTab(contentType: TabContentType): string {
  const id = useAppStore.getState().addTab("Tab", "local", undefined, { contentType });
  const panel = getAllLeaves(layoutState().rootPanel).find((p) => p.tabs.some((t) => t.id === id))!;
  useAppStore.getState().setActivePanel(panel.id);
  useAppStore.getState().setActiveTab(id, panel.id);
  return id;
}

function fakeToolbar(over: Partial<RemoteDesktopToolbarActions> = {}) {
  return {
    sendCtrlAltDel: vi.fn(),
    sendWindowsKey: undefined,
    toggleClipboard: vi.fn(),
    toggleFiles: vi.fn(),
    filesUnavailableReason: null,
    scaleModes: ["fit", "pixel", "match"],
    setScaleMode: vi.fn(),
    toggleFullscreen: vi.fn(),
    ...over,
  } satisfies RemoteDesktopToolbarActions;
}

const unregister: Array<() => void> = [];
/** Register `toolbar` (or none) as `tabId`'s controls for this test. */
function register(tabId: string, toolbar: RemoteDesktopToolbarActions | null) {
  const disconnect = vi.fn();
  unregister.push(
    registerPaneSessionControls(tabId, { disconnect, reconnect: vi.fn(), toolbar: () => toolbar })
  );
  return disconnect;
}

/** Press `combo` on `element`; returns the dispatched event. */
function press(element: Element, combo: KeyCombo, type = "keydown"): KeyboardEvent {
  const event = new KeyboardEvent(type, {
    key: combo.key,
    code: `Key${combo.key.toUpperCase()}`,
    ctrlKey: !!combo.ctrl,
    shiftKey: !!combo.shift,
    altKey: !!combo.alt,
    metaKey: !!combo.meta,
    bubbles: true,
    cancelable: true,
  });
  element.addEventListener(type, (e) => handleRemoteDesktopShortcut(e as KeyboardEvent), {
    once: true,
    capture: true,
  });
  element.dispatchEvent(event);
  return event;
}

const paletteIds = () => buildCommands().filter((c) => IDS.includes(c.id));

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  clearOverrides();
});

afterEach(() => {
  unregister.splice(0).forEach((off) => off());
  clearOverrides();
  document.body.innerHTML = "";
});

describe("remote desktop commands in the binding table (#9545)", () => {
  it("ship unbound in the Remote desktop group, with the toolbar's icons", () => {
    for (const action of IDS) {
      const binding = DEFAULT_BINDINGS.find((b) => b.action === action);
      expect(binding, action).toMatchObject({
        category: "remote-desktop",
        scope: "remote-desktop",
        macDefault: null,
        winLinuxDefault: null,
        configurable: true,
      });
      expect(commandIcon(action), action).not.toBe(DEFAULT_COMMAND_ICON);
      expect(CONTEXT_COMMANDS[action], action).toBeDefined();
    }
  });

  it("are listed in docs/keyboard-shortcuts.md", () => {
    const docs = readFileSync(DOCS, "utf8");
    const start = docs.indexOf("## Remote desktop actions");
    expect(start).toBeGreaterThanOrEqual(0);
    const section = docs.slice(start, docs.indexOf("\n## ", start + 1));
    for (const action of IDS) {
      const label = DEFAULT_BINDINGS.find((b) => b.action === action)!.label;
      expect(section, label).toMatch(
        new RegExp(`\\| ${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} +\\|`)
      );
    }
  });

  it("never take a key from a terminal, even when bound", () => {
    setOverride("remote-desktop-send-ctrl-alt-del", { key: "End", ctrl: true, alt: true });
    const event = new KeyboardEvent("keydown", { key: "End", ctrlKey: true, altKey: true });
    expect(findMatchingAction(event)).toBeNull();
  });
});

describe("remote desktop commands in the palette (#9545)", () => {
  it("are listed only while a remote desktop tab is active", () => {
    addActiveTab("terminal");
    expect(paletteIds()).toEqual([]);
    const tabId = addActiveTab("remote-desktop");
    register(tabId, fakeToolbar());
    expect(paletteIds().map((c) => c.id)).toEqual(
      IDS.filter((id) => id !== "remote-desktop-send-windows-key")
    );
    expect(paletteIds().find((c) => c.id === "remote-desktop-send-ctrl-alt-del")?.label).toBe(
      "Send Ctrl+Alt+Del"
    );
  });

  it("run what the toolbar runs", () => {
    const tabId = addActiveTab("remote-desktop");
    const toolbar = fakeToolbar({ sendWindowsKey: vi.fn() });
    const disconnect = register(tabId, toolbar);
    const run = (id: string) =>
      buildCommands()
        .find((c) => c.id === id)!
        .run();
    run("remote-desktop-send-ctrl-alt-del");
    run("remote-desktop-send-windows-key");
    run("remote-desktop-toggle-clipboard");
    run("remote-desktop-toggle-files");
    run("remote-desktop-scale-pixel");
    run("remote-desktop-toggle-fullscreen");
    run("remote-desktop-disconnect");
    expect(toolbar.sendCtrlAltDel).toHaveBeenCalledTimes(1);
    expect(toolbar.sendWindowsKey).toHaveBeenCalledTimes(1);
    expect(toolbar.toggleClipboard).toHaveBeenCalledTimes(1);
    expect(toolbar.toggleFiles).toHaveBeenCalledTimes(1);
    expect(toolbar.setScaleMode).toHaveBeenCalledWith("pixel");
    expect(toolbar.toggleFullscreen).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("say why while the session is not connected", () => {
    const tabId = addActiveTab("remote-desktop");
    register(tabId, null);
    const cad = buildCommands().find((c) => c.id === "remote-desktop-send-ctrl-alt-del")!;
    expect(cad.available).toBe(false);
    expect(cad.unavailableReason).toBe("The remote desktop is not connected");
  });

  it("follow the toolbar's view-only, Files and fixed-resolution states", () => {
    const tabId = addActiveTab("remote-desktop");
    register(
      tabId,
      fakeToolbar({
        sendCtrlAltDel: undefined,
        filesUnavailableReason: "No file route",
        scaleModes: ["fit", "pixel"],
      })
    );
    const byId = (id: string) => buildCommands().find((c) => c.id === id)!;
    expect(byId("remote-desktop-send-ctrl-alt-del").unavailableReason).toBe(
      "The session is view-only"
    );
    expect(byId("remote-desktop-toggle-files").unavailableReason).toBe("No file route");
    expect(byId("remote-desktop-scale-match").available).toBe(false);
    expect(byId("remote-desktop-scale-fit").available).toBe(true);
  });

  it("turn Match window off with the reason after the server refused to resize (#9768)", () => {
    const tabId = addActiveTab("remote-desktop");
    const toolbar = fakeToolbar({
      scaleOffReasons: { match: "This server can't change its screen size." },
    });
    register(tabId, toolbar);
    const byId = (id: string) => buildCommands().find((c) => c.id === id)!;
    const match = byId("remote-desktop-scale-match");
    expect(match.available).toBe(false);
    expect(match.unavailableReason).toBe("This server can't change its screen size.");
    expect(byId("remote-desktop-scale-fit").available).toBe(true);
  });

  it("hide Files where the toolbar hides it", () => {
    const tabId = addActiveTab("remote-desktop");
    register(tabId, fakeToolbar({ toggleFiles: undefined }));
    expect(paletteIds().map((c) => c.id)).not.toContain("remote-desktop-toggle-files");
  });
});

describe("remote desktop keys (#9545)", () => {
  it("sends Ctrl+Alt+Del on a bound key pressed in the captured canvas", () => {
    const tabId = addActiveTab("remote-desktop");
    const toolbar = fakeToolbar();
    register(tabId, toolbar);
    setOverride("remote-desktop-send-ctrl-alt-del", { key: "k", ctrl: true, alt: true });
    const canvas = document.body.appendChild(document.createElement("canvas"));
    const down = press(canvas, { key: "k", ctrl: true, alt: true });
    expect(down.defaultPrevented).toBe(true);
    expect(toolbar.sendCtrlAltDel).toHaveBeenCalledTimes(1);
    // Its key-up never reaches the remote either.
    expect(press(canvas, { key: "k", ctrl: true, alt: true }, "keyup").defaultPrevented).toBe(true);
  });

  it("leaves an unbound key, a text field and an unconnected tab alone", () => {
    const tabId = addActiveTab("remote-desktop");
    const toolbar = fakeToolbar();
    register(tabId, toolbar);
    const canvas = document.body.appendChild(document.createElement("canvas"));
    expect(press(canvas, { key: "k", ctrl: true, alt: true }).defaultPrevented).toBe(false);
    setOverride("remote-desktop-send-ctrl-alt-del", { key: "k", ctrl: true, alt: true });
    const draft = document.body.appendChild(document.createElement("textarea"));
    expect(press(draft, { key: "k", ctrl: true, alt: true }).defaultPrevented).toBe(false);
    expect(toolbar.sendCtrlAltDel).not.toHaveBeenCalled();
    unregister.splice(0).forEach((off) => off());
    register(tabId, null);
    expect(press(canvas, { key: "k", ctrl: true, alt: true }).defaultPrevented).toBe(false);
  });

  it("does nothing on a terminal tab", () => {
    addActiveTab("terminal");
    setOverride("remote-desktop-send-ctrl-alt-del", { key: "k", ctrl: true, alt: true });
    const el = document.body.appendChild(document.createElement("div"));
    expect(press(el, { key: "k", ctrl: true, alt: true }).defaultPrevented).toBe(false);
  });
});
