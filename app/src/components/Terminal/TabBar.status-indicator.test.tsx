import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TabBar } from "./TabBar";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { TerminalTab } from "@/types/terminal";
import { checkA11y } from "@/test/axe";
import {
  connecting,
  disconnected,
  flushSessionRegion,
  reconnecting,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { mockReducedMotion } from "@/test/reducedMotion";

// Render the real Tab so we exercise the actual status-indicator markup, but stub
// the dnd-kit sortable wrapper and the terminal registry so it mounts in jsdom.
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

function makeTerminalTab(id: string, isActive: boolean): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: `Tab ${id}`,
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: {} },
    panelId: PANEL_ID,
    isActive,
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

/** The status icon's shape identity — the lucide svg's class (e.g. `lucide-circle`). */
function iconShapeFor(tabId: string): string | null {
  return dotFor(tabId)?.querySelector("svg")?.getAttribute("class") ?? null;
}

function resetStore() {
  useAppStore.setState({ terminalSpawnErrors: {} });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  resetStore();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("TabBar — non-colour status indicator", () => {
  it("renders an icon shape (not just a coloured dot) for the connected state", async () => {
    await render([makeTerminalTab("t1", true)]);
    const shape = iconShapeFor("t1");
    expect(shape).not.toBeNull();
    // A real svg icon is present, so status is conveyed by shape, not colour alone.
    expect(dotFor("t1")?.querySelector("svg")).not.toBeNull();
  });

  it("uses a distinct shape for each connection status", async () => {
    await render([
      makeTerminalTab("connected", true),
      makeTerminalTab("connecting", false),
      makeTerminalTab("failed", false),
      makeTerminalTab("disconnected", false),
    ]);
    // Drive each tab into its state.
    act(() => {
      harness.transport.setSession("connecting", connecting());
      harness.transport.setSession("disconnected", disconnected());
    });
    act(() => {
      useAppStore.setState({ terminalSpawnErrors: { failed: "boom" } });
    });
    await flushSessionRegion();

    const shapes = [
      iconShapeFor("connected"),
      iconShapeFor("connecting"),
      iconShapeFor("failed"),
      iconShapeFor("disconnected"),
    ];
    // Every state resolved to an icon…
    expect(shapes.every((s) => typeof s === "string" && s.length > 0)).toBe(true);
    // …and every icon is a distinct silhouette (no two states share a shape).
    expect(new Set(shapes).size).toBe(shapes.length);
  });

  it("marks the connecting spinner as essential motion so reduced motion renders it static (#4039)", async () => {
    harness.transport.setSession("t1", connecting());
    await render([makeTerminalTab("t1", true)]);
    await flushSessionRegion();
    const icon = dotFor("t1")?.querySelector("svg");
    expect(icon?.getAttribute("class")).toContain("motion-essential-spinner");
  });

  // #4039: under reduced motion the connecting glyph is static, so a steady
  // "Connecting…" text label appears beside it; with full motion it does not.
  it("shows a steady 'Connecting…' label beside the static spinner under reduced motion", async () => {
    const motion = mockReducedMotion(true);
    try {
      harness.transport.setSession("t1", connecting());
      await render([makeTerminalTab("t1", true)]);
      await flushSessionRegion();
      const label = document.querySelector("[data-testid='tab-state-label-t1']");
      expect(label?.textContent).toBe("Connecting…");
      expect(dotFor("t1")?.nextElementSibling).toBe(label);
    } finally {
      motion.restore();
    }
  });

  it("adds no extra connecting label with full motion", async () => {
    const motion = mockReducedMotion(false);
    try {
      harness.transport.setSession("t1", connecting());
      await render([makeTerminalTab("t1", true)]);
      await flushSessionRegion();
      expect(document.querySelector("[data-testid='tab-state-label-t1']")).toBeNull();
    } finally {
      motion.restore();
    }
  });

  it("keeps a persistent accessible name on the indicator (legible without hover)", async () => {
    await render([makeTerminalTab("t1", true)]);
    const dot = dotFor("t1");
    expect(dot?.getAttribute("role")).toBe("img");
    expect(dot?.getAttribute("aria-label")).toBe("Connected");
    // The inner icon is decorative — its meaning is carried by the labelled wrapper.
    expect(dot?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("has no accessibility violations on the status indicator itself", async () => {
    // Scope the audit to the indicator: the surrounding tab strip has a separate,
    // pre-existing `nested-interactive` structure (role=tab + close button) that is
    // out of scope here.
    await render([makeTerminalTab("failed", true)]);
    act(() => {
      useAppStore.setState({ terminalSpawnErrors: { failed: "boom" } });
    });
    const dot = dotFor("failed");
    expect(dot).not.toBeNull();
    expect(await checkA11y(dot as HTMLElement)).toHaveNoViolations();
  });
});

// #8641: the mark reads what the pane reads, so the tab never says Connected
// or Connection failed while its pane says otherwise.
describe("TabBar — the mark matches the pane (#8641)", () => {
  afterEach(() => {
    useAppStore.setState({
      terminalAutoRetryCount: {},
      terminalWaitingForAgent: {},
      terminalReattaching: {},
      sessionOwners: {},
    });
  });

  it("names the client-side connect phases and a window take-over", async () => {
    await render([
      makeTerminalTab("retry", true),
      makeTerminalTab("waiting", false),
      makeTerminalTab("restoring", false),
      makeTerminalTab("taken", false),
    ]);
    act(() => {
      useAppStore.setState((s) => ({
        terminalSpawnErrors: { retry: "Agent not connected", waiting: "Agent not connected" },
        terminalAutoRetryCount: { retry: 2 },
        terminalWaitingForAgent: { waiting: "agent-1" },
        terminalReattaching: { restoring: true },
        tabContent: {
          ...s.tabContent,
          taken: { ...s.tabContent.taken, sessionId: "sess-taken" },
        } as typeof s.tabContent,
        sessionOwners: { "sess-taken": "win-1" },
        windowLabel: "main",
      }));
    });
    await flushAsync();
    expect(dotFor("retry")?.getAttribute("aria-label")).toBe("Reconnecting");
    // #9390: the pane says "Waiting for the agent to connect".
    expect(dotFor("waiting")?.getAttribute("aria-label")).toBe("Waiting for agent");
    expect(dotFor("waiting")?.className).toContain("tab__state-dot--waiting");
    expect(dotFor("restoring")?.getAttribute("aria-label")).toBe("Restoring session");
    expect(dotFor("taken")?.getAttribute("aria-label")).toMatch(/^Taken over by /);
  });

  it("names a reconnect waiting for its unplugged serial device by the device, without a spinner (#9390)", async () => {
    const motion = mockReducedMotion(true);
    try {
      await render([makeTerminalTab("serial", true), makeTerminalTab("drop", false)]);
      act(() => {
        harness.transport.setSession("serial", {
          ...reconnecting({ phase: "waiting", attempt: 0, delayMs: 1000 }),
          waitingForDevice: "/dev/tty.usbserial-A10K3P2Q",
        });
        harness.transport.setSession(
          "drop",
          reconnecting({ phase: "waiting", attempt: 1, delayMs: 1000 })
        );
      });
      await flushSessionRegion();
      const dot = dotFor("serial");
      expect(dot?.getAttribute("aria-label")).toBe("Waiting for tty.usbserial-A10K3P2Q");
      expect(dot?.className).toContain("tab__state-dot--waiting");
      expect(dot?.querySelector("svg")?.getAttribute("class") ?? "").not.toContain(
        "motion-essential-spinner"
      );
      // No steady "Reconnecting" text beside it under reduced motion.
      expect(document.querySelector("[data-testid='tab-state-label-serial']")).toBeNull();
      // A plain drop still reads Reconnecting.
      expect(dotFor("drop")?.getAttribute("aria-label")).toBe("Reconnecting");
    } finally {
      motion.restore();
    }
  });
});
