/**
 * Every palette command can get a key (#9478): the app commands and the
 * palette's own pickers are key bindings with no default, so Settings ▸
 * Keyboard lists them as "Not set", a bound key runs them outside the palette,
 * and the palette shows the key a user bound.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildCommands, PALETTE_COMMAND_RUNNERS } from "./commands";
import { buildAppCommands } from "./appCommands";
import {
  APP_COMMAND_BINDINGS,
  DEFAULT_BINDINGS,
  PALETTE_AGENT_BINDINGS,
  PALETTE_PICKER_BINDINGS,
  clearOverrides,
  getActionAccelerator,
  setOverride,
} from "./keybindings";
import { useAppStore } from "@/store/appStore";
import { usePluginUpdateStore } from "@/plugins/pluginUpdateStore";
import { setActiveWorkspaceLocal } from "@/services/workspaceSettings";
import { commandEntries } from "@/components/CommandPalette/paletteCommandEntries";
import { PICKER_COMMANDS, PICKERS } from "@/components/CommandPalette/paletteEntry";
import { remoteAgentEntries } from "@/components/CommandPalette/paletteAgentEntries";
import { shortcutNameMatchesQuery } from "@/components/KeyboardShortcuts/shortcutSearch";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { useQuickConnectRequest } from "@/components/RecentSessionsSidebar/quickConnectRequest";
import type { InstalledPlugin, PluginIndexEntryView } from "@/types/plugin";
import type { KeyCombo } from "@/types/keybindings";
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";

vi.mock("@/themes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/themes")>()),
  applyTheme: vi.fn(),
}));

setupSettingsRegion();

/**
 * Palette commands that are not key bindings, with the reason.
 *
 * - `bulk-edit-connections` — edits the connection tree's multi-selection
 *   (#7231); it is listed only while the tree holds one, and its menu runs it.
 */
const NOT_BINDABLE: ReadonlySet<string> = new Set(["bulk-edit-connections"]);

/**
 * Pickers a binding outside {@link PICKER_COMMANDS} opens, by that binding's
 * action (#9548): its runner opens the palette on the picker.
 */
const PICKERS_OPENED_BY: Readonly<Record<string, string>> = {
  tabs: "go-to-tab",
  "move-tab-to-group": "move-tab-to-tab-group",
};

/**
 * Pickers no key opens, with the reason.
 *
 * - `broadcast` — runs an automation on the broadcast group; the palette lists
 *   it only while broadcasting is on.
 * - `service-actions` — one service's other actions, opened by Alt+Enter on
 *   its row (#10108); it has no meaning without that row.
 */
const NOT_BINDABLE_PICKERS: ReadonlySet<string> = new Set(["broadcast", "service-actions"]);

const PALETTE_DIR = resolve(__dirname, "..", "components", "CommandPalette");

/**
 * The palette's fixed `command:` entry keys, read from its sources (#9777): a
 * key written as a template (`command:${verb}-agent-${agent.id}`) is a
 * per-item row (an agent's, a service's, a shell's), which no key binds.
 */
function fixedCommandKeys(): string[] {
  return readdirSync(PALETTE_DIR)
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
    .flatMap((name) =>
      [...readFileSync(join(PALETTE_DIR, name), "utf8").matchAll(/key:\s*"command:([^"]+)"/g)].map(
        (m) => m[1]
      )
    );
}

const DOCS = resolve(__dirname, "..", "..", "..", "docs", "keyboard-shortcuts.md");

const ALL_ON = {
  stateLabels: {},
  canBrowseFiles: true,
  canToggleFavorite: true,
  canMoveTab: true,
  canMoveAllTabs: true,
  bulkSelection: ["a", "b"],
  openBulkEdit: () => {},
};

/** Every app command, the conditional ones included: a plugin update waits, a workspace is active. */
function everyAppCommand() {
  useAppStore.setState({
    plugins: [
      {
        manifest: { id: "a", version: "1.0.0" },
        state: "active",
        installedAt: 0,
      } as unknown as InstalledPlugin,
    ],
  });
  usePluginUpdateStore.setState({
    indexOffers: {
      a: { entry: { id: "a", version: "2.0.0" }, installedVersion: "1.0.0" },
    } as unknown as Record<string, PluginIndexEntryView>,
  });
  setActiveWorkspaceLocal({ id: "ws-1", name: "Ops", settings: {} });
  return buildAppCommands();
}

const binding = (action: string) => DEFAULT_BINDINGS.find((b) => b.action === action);
const COMBO: KeyCombo = { key: "k", ctrl: true, alt: true, shift: true };

beforeEach(() => {
  clearOverrides();
  useAppStore.setState({ ...useAppStore.getInitialState() });
  usePluginUpdateStore.setState({ entries: {}, indexOffers: {} });
  seedSettings({ showRecentSessions: undefined });
});

afterEach(() => {
  setActiveWorkspaceLocal(null);
  clearOverrides();
});

describe("every palette command is a key binding (#9478)", () => {
  it("lists each app command and palette command as a registry action", () => {
    const ids = [
      ...everyAppCommand().map((c) => c.id),
      ...commandEntries(ALL_ON).map((e) => e.key.replace(/^command:/, "")),
    ];
    const known = new Set(DEFAULT_BINDINGS.map((b) => b.action));
    expect(ids.filter((id) => !known.has(id) && !NOT_BINDABLE.has(id))).toEqual([]);
  });

  it("binds every fixed palette command, wherever its entry is built (#9777)", () => {
    const keys = fixedCommandKeys();
    expect(keys).toContain("new-remote-agent");
    const known = new Set(DEFAULT_BINDINGS.map((b) => b.action));
    expect(keys.filter((id) => !known.has(id) && !NOT_BINDABLE.has(id))).toEqual([]);
  });

  it("binds no app command or picker that the palette does not offer", () => {
    const offered = new Set(everyAppCommand().map((c) => c.id));
    expect(APP_COMMAND_BINDINGS.map((b) => b.action).filter((a) => !offered.has(a))).toEqual([]);
    expect(PALETTE_PICKER_BINDINGS.map((b) => b.action).sort()).toEqual(
      Object.keys(PICKER_COMMANDS).sort()
    );
  });

  it("lets a key open every picker, so a new picker cannot be missed (#9548)", () => {
    const pickerCommands: Record<string, string> = PICKER_COMMANDS;
    const opened = new Set([
      ...Object.values(pickerCommands),
      ...Object.keys(PICKERS_OPENED_BY).filter((mode) => binding(PICKERS_OPENED_BY[mode])),
    ]);
    expect(
      Object.keys(PICKERS).filter((mode) => !opened.has(mode) && !NOT_BINDABLE_PICKERS.has(mode))
    ).toEqual([]);
  });

  it("opens the palette on its picker when a picker's key runs", () => {
    for (const [action, picker] of Object.entries(PICKER_COMMANDS)) {
      useAppStore.setState({ commandPaletteOpen: false, commandPalettePicker: null });
      PALETTE_COMMAND_RUNNERS[action].run();
      expect(useAppStore.getState().commandPalettePicker, action).toBe(picker);
      expect(useAppStore.getState().commandPaletteOpen, action).toBe(true);
    }
  });

  it("lists each picker binding in the docs' table of keyless palette commands", () => {
    const docs = readFileSync(DOCS, "utf8");
    const rows = docs.split("\n").filter((line) => /^\| \S.* \(pickers\)\s*\|/.test(line));
    const listed = rows.flatMap((row) =>
      row
        .split("|")[2]
        .split(",")
        .map((name) => name.trim())
    );
    expect(PALETTE_PICKER_BINDINGS.map((b) => b.label).filter((l) => !listed.includes(l))).toEqual(
      []
    );
  });

  it("ships each with no default key on either platform", () => {
    for (const b of [
      ...APP_COMMAND_BINDINGS,
      ...PALETTE_PICKER_BINDINGS,
      ...PALETTE_AGENT_BINDINGS,
    ]) {
      expect(b.macDefault, b.action).toBeNull();
      expect(b.winLinuxDefault, b.action).toBeNull();
      expect(b.configurable, b.action).toBe(true);
      expect(getActionAccelerator(b.action), b.action).toBeNull();
    }
  });

  it("gives each binding its palette row's name", () => {
    const dynamic = new Set(["review-plugin-updates", "leave-workspace"]);
    for (const command of everyAppCommand()) {
      if (dynamic.has(command.id)) continue;
      expect(binding(command.id)?.label, command.id).toBe(command.label);
    }
    for (const [action, picker] of Object.entries(PICKER_COMMANDS)) {
      expect(binding(action)?.label).toBe(PICKERS[picker].title);
    }
  });

  it("lists New connection… once in the palette", () => {
    expect(buildCommands().filter((c) => c.id === "new-connection")).toHaveLength(1);
  });
});

describe("a bound key shows on the palette row (#9478)", () => {
  it("on an app command", () => {
    expect(buildCommands().find((c) => c.id === "new-connection")?.accelerator).toBeNull();
    setOverride("new-connection", COMBO);
    const accelerator = buildCommands().find((c) => c.id === "new-connection")?.accelerator;
    expect(accelerator).toBe(getActionAccelerator("new-connection"));
    expect(accelerator).toMatch(/K$/);
  });

  it("on a picker command", () => {
    setOverride("browse-files-on", COMBO);
    const row = commandEntries(ALL_ON).find((e) => e.key === "command:browse-files-on");
    expect(row?.kind === "command" && row.accelerator).toBe(
      getActionAccelerator("browse-files-on")
    );
  });
});

describe("New remote agent… is bindable like New connection… (#9777)", () => {
  const newAgentRow = () =>
    remoteAgentEntries({
      remoteAgents: [],
      agentCandidates: [],
      setupPhases: {},
      desktopVersion: null,
    }).find((e) => e.key === "command:new-remote-agent");

  it("is a binding in New connection's group, with the palette row's name", () => {
    expect(binding("new-remote-agent")?.category).toBe(binding("new-connection")?.category);
    expect(binding("new-remote-agent")?.label).toBe(newAgentRow()?.label);
  });

  it("shows a bound key on its palette row", () => {
    const accelerator = () => {
      const row = newAgentRow();
      return row?.kind === "command" ? row.accelerator : undefined;
    };
    expect(accelerator()).toBeNull();
    setOverride("new-remote-agent", COMBO);
    expect(getActionAccelerator("new-remote-agent")).toMatch(/K$/);
    expect(accelerator()).toBe(getActionAccelerator("new-remote-agent"));
  });
});

describe("Quick connect… is a command (#10100)", () => {
  it("is offered in the palette, bindable with no key, in New connection's group", () => {
    const command = buildAppCommands().find((c) => c.id === "quick-connect");
    expect(command?.label).toBe("Quick connect…");
    expect(binding("quick-connect")?.label).toBe("Quick connect…");
    expect(binding("quick-connect")?.category).toBe(binding("new-connection")?.category);
    expect(binding("quick-connect")?.macDefault).toBeNull();
    expect(binding("quick-connect")?.winLinuxDefault).toBeNull();
  });

  it("is not offered while Recent sessions is turned off, and says why", () => {
    seedSettings({ showRecentSessions: false });
    expect(buildAppCommands().some((c) => c.id === "quick-connect")).toBe(false);
    expect(PALETTE_COMMAND_RUNNERS["quick-connect"].unavailableReason).toBe(
      "This view is turned off in Settings"
    );
  });
});

describe("Settings ▸ Keyboard finds them by their palette words (#9478)", () => {
  it.each([
    ["new-connection", "ssh"],
    ["quick-connect", "user@host"],
    ["documentation", "docs"],
    ["network-tool-dns-lookup", "nslookup"],
    ["leave-workspace", "exit workspace"],
    ["browse-files-on", "sftp"],
    ["toggle-favorite", "star"],
  ])("finds %s by %s", (action, query) => {
    expect(shortcutNameMatchesQuery(binding(action)!, query)).toBe(true);
  });
});

describe("a bound key runs the command outside the palette (#9478)", () => {
  let container: HTMLDivElement;
  let root: Root;

  function Harness() {
    useKeyboardShortcuts();
    return null;
  }

  function press(combo: KeyCombo): boolean {
    const event = new KeyboardEvent("keydown", {
      key: combo.key,
      ctrlKey: !!combo.ctrl,
      altKey: !!combo.alt,
      shiftKey: !!combo.shift,
      metaKey: !!combo.meta,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(event);
    return event.defaultPrevented;
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(createElement(Harness)));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("opens the connection editor on New connection…", () => {
    const openConnectionEditorTab = vi.fn();
    useAppStore.setState({ openConnectionEditorTab });
    setOverride("new-connection", COMBO);

    expect(press(COMBO)).toBe(true);
    expect(openConnectionEditorTab).toHaveBeenCalledWith("new");
  });

  it("opens New remote agent on its key (#9777)", () => {
    const openConnectionEditorTab = vi.fn();
    useAppStore.setState({ openConnectionEditorTab });
    setOverride("new-remote-agent", COMBO);

    expect(press(COMBO)).toBe(true);
    expect(openConnectionEditorTab).toHaveBeenCalledWith("new-remote-agent");
  });

  it("opens Recent sessions' quick-connect field on Quick connect… (#10100)", () => {
    useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false });
    setOverride("quick-connect", COMBO);

    expect(press(COMBO)).toBe(true);
    expect(useAppStore.getState().sidebarView).toBe("recent-sessions");
    expect(useQuickConnectRequest.getState().requested).toBe(true);
    useQuickConnectRequest.getState().take();
  });

  it("opens the palette on a picker, as Go to tab… does", () => {
    setOverride("browse-files-on", COMBO);

    expect(press(COMBO)).toBe(true);
    expect(useAppStore.getState().commandPaletteOpen).toBe(true);
    expect(useAppStore.getState().commandPalettePicker).toBe("browse-files");
  });

  it("has a runner for every palette command binding", () => {
    for (const b of [
      ...APP_COMMAND_BINDINGS,
      ...PALETTE_PICKER_BINDINGS,
      ...PALETTE_AGENT_BINDINGS,
    ]) {
      expect(PALETTE_COMMAND_RUNNERS[b.action], b.action).toBeDefined();
    }
  });
});
