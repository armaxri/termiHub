/**
 * Tests for what the broadcast scope dialog says each scope reaches (#9116):
 * every scope lists its receivers with their connection state through the
 * shared member row, the labels say what "All" and "panel" cover, and the
 * options and the Start button show one count, the connected receivers with
 * the source included, matching the fan-out's connected set.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

import { BroadcastScopeDialog } from "./BroadcastScopeDialog";
import { useAppStore } from "@/store/appStore";
import { currentBroadcastView, ensureBroadcastSubscribed } from "@/store/broadcastBridge";
import { installBroadcastHarness } from "@/test/broadcastHarness";
import { seedLayoutState } from "@/test/layoutState";
import type { BroadcastScope, LeafPanel, SplitContainer, TerminalTab } from "@/types/terminal";

let container: HTMLDivElement;
let root: Root;
let harness: ReturnType<typeof installBroadcastHarness>;

/** A terminal tab; `connected: false` leaves it without a session, so the fan-out skips it. */
function term(id: string, panelId: string, connected = true): TerminalTab {
  return {
    id,
    sessionId: connected ? `sess-${id}` : null,
    title: `host-${id}`,
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: {} },
    panelId,
    isActive: id === "src",
  };
}

/**
 * Two panels: the source's (src, near, down: not connected) and another
 * (far), so "panel" reaches 2 and "all" reaches 3, with one not connected.
 */
function seed(scope: BroadcastScope) {
  const left: LeafPanel = {
    type: "leaf",
    id: "left",
    tabs: [term("src", "left"), term("near", "left"), term("down", "left", false)],
    activeTabId: "src",
  };
  const right: LeafPanel = {
    type: "leaf",
    id: "right",
    tabs: [term("far", "right")],
    activeTabId: "far",
  };
  const split: SplitContainer = {
    type: "split",
    id: "split",
    direction: "horizontal",
    children: [left, right],
  };
  seedLayoutState({ rootPanel: split, activePanelId: "left" });
  harness.transport.seed({ lastScope: scope });
}

const q = (sel: string) => document.querySelector<HTMLElement>(sel);
const startLabel = () => q('[data-testid="broadcast-scope-confirm"]')?.textContent;

function render() {
  act(() => {
    root.render(<BroadcastScopeDialog open onOpenChange={() => {}} sourceTabId="src" />);
  });
}

/** The scope select's option labels, read from the open listbox. */
function optionLabels(): string[] {
  const trigger = q('[data-testid="broadcast-scope-select"]') as HTMLButtonElement;
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const labels = Array.from(document.querySelectorAll('[role="option"]')).map(
    (o) => o.textContent ?? ""
  );
  act(() => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
  });
  return labels;
}

/** The listed rows: test id suffix, role, connected flag. */
function listedRows() {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid^="broadcast-scope-target-"]')
  ).map((row) => ({
    id: row.dataset.testid!.replace("broadcast-scope-target-", ""),
    role: row.dataset.role,
    connected: row.dataset.connected,
    text: row.textContent ?? "",
  }));
}

describe("BroadcastScopeDialog — what each scope reaches (#9116)", () => {
  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    harness = installBroadcastHarness();
    await ensureBroadcastSubscribed();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    harness.teardown();
    vi.clearAllMocks();
  });

  it("labels say what All and panel cover, with the connected count", () => {
    seed("all");
    render();
    const labels = optionLabels();
    expect(labels).toContain("All terminals in this tab group (3, +1 not connected)");
    expect(labels).toContain("All in this panel (2, +1 not connected)");
  });

  it("the All scope lists every receiver with its connection state, the source first", () => {
    seed("all");
    render();
    const rows = listedRows();
    expect(rows.map((r) => r.id)).toEqual(["src", "near", "down", "far"]);
    expect(rows.map((r) => r.role)).toEqual(["source", "target", "target-offline", "target"]);
    expect(rows.find((r) => r.id === "down")?.connected).toBe("false");
    expect(rows[0].text).toContain("Typing here");
    expect(rows.find((r) => r.id === "down")?.text).toContain("Not connected");
    expect(rows.find((r) => r.id === "far")?.text).toContain("SSH");
  });

  it("the panel scope lists only the source's panel", () => {
    seed("panel");
    render();
    expect(listedRows().map((r) => r.id)).toEqual(["src", "near", "down"]);
  });

  it("the Start button shows the option's count, the connected set the fan-out reaches", () => {
    seed("all");
    render();
    expect(startLabel()).toBe("Start broadcast (3)");
    act(() => q('[data-testid="broadcast-scope-confirm"]')!.click());
    // The started broadcast reaches exactly that many: the fan-out's connected set.
    expect(currentBroadcastView().active).toBe(true);
    const reached = useAppStore.getState().getBroadcastTargetTabIds();
    expect(reached.sort()).toEqual(["far", "near", "src"]);
  });

  it("the panel scope's Start count matches its option", () => {
    seed("panel");
    render();
    expect(startLabel()).toBe("Start broadcast (2)");
  });

  it("the custom picker rows show each terminal's connection state", () => {
    seed("custom");
    render();
    const rows = listedRows();
    expect(rows.map((r) => r.id)).toEqual(["src", "near", "down", "far"]);
    expect(rows.find((r) => r.id === "down")?.connected).toBe("false");
    expect(rows.find((r) => r.id === "near")?.connected).toBe("true");
    // The picker keeps its check boxes.
    expect(q('[data-testid="broadcast-target-down"]')).toBeTruthy();
  });
});
