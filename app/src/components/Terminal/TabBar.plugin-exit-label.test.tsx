/**
 * A crashed plugin tab's mark is named by its crash strip (#8288).
 *
 * A tab whose sandboxed plugin process failed draws the failure octagon
 * (#8286); its name used to be the generic "Connection failed" while the
 * pane's strip said "The plugin stopped unexpectedly". The mark's tooltip and
 * accessible name now read the strip's heading for each failure kind.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TabBar } from "./TabBar";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useShellPromptStore } from "@/store/shellPromptStore";
import { TerminalTab } from "@/types/terminal";
import type { PluginSessionExit } from "@/store/sessionBridge";
import {
  disconnected,
  flushSessionRegion,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { PLUGIN_EXIT_HEADINGS } from "./pluginExitCopy";
import { STATUS_LABELS } from "./tabStatusIcons";

vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  horizontalListSortingStrategy: {},
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

vi.mock("./TerminalRegistry", () => ({
  useTerminalRegistry: () => ({
    clearTerminal: vi.fn(),
    saveTerminalToFile: vi.fn().mockResolvedValue(undefined),
    copyTerminalToClipboard: vi.fn().mockResolvedValue(undefined),
    openTerminalInEditor: vi.fn(),
  }),
}));

vi.mock("./ColorPickerDialog", () => ({ ColorPickerDialog: () => null }));
vi.mock("./RenameDialog", () => ({ RenameDialog: () => null }));

const PANEL_ID = "panel-1";

const harness = installSessionLifecycleHarness();

function pluginTab(id: string): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: `Plugin ${id}`,
    connectionType: "acme-modbus",
    contentType: "terminal",
    config: { type: "acme-modbus", config: {} },
    panelId: PANEL_ID,
    isActive: true,
  };
}

function pluginExit(kind: PluginSessionExit["kind"]): PluginSessionExit {
  return {
    pluginId: "acme-modbus",
    pluginName: "Acme Modbus Terminal",
    kind,
    message: "plugin process exited with signal 11",
  };
}

let container: HTMLDivElement;
let root: Root;

async function render(tabs: TerminalTab[]) {
  act(() => {
    root.render(
      <TooltipProvider>
        <TabBar panelId={PANEL_ID} tabs={tabs} />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

function dotFor(tabId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="tab-state-dot-${tabId}"]`);
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({ terminalSpawnErrors: {} });
  useShellPromptStore.setState({ awaitingFirstPrompt: {} });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("TabBar — a crashed plugin tab's mark (#8288)", () => {
  it.each(["crashed", "notResponding", "outOfMemory", "invalidData"] as const)(
    "names a %s plugin's failed mark by its crash strip's heading",
    async (kind) => {
      harness.transport.setSession("t1", {
        ...disconnected("unexpected"),
        pluginExit: pluginExit(kind),
      });
      await render([pluginTab("t1")]);
      await flushSessionRegion();
      const dot = dotFor("t1");
      expect(dot?.className).toContain("tab__state-dot--failed");
      expect(dot?.getAttribute("aria-label")).toBe(PLUGIN_EXIT_HEADINGS[kind]);
      // The tab\'s one tooltip names the state (#9751).
      expect(dot?.closest("[data-tooltip]")?.getAttribute("data-tooltip")).toContain(
        PLUGIN_EXIT_HEADINGS[kind]
      );
    }
  );

  it("keeps the status word on a plugin tab whose plugin did not fail", async () => {
    harness.transport.setSession("t1", disconnected("unexpected"));
    await render([pluginTab("t1")]);
    await flushSessionRegion();
    expect(dotFor("t1")?.getAttribute("aria-label")).toBe(STATUS_LABELS.disconnected);
  });
});
