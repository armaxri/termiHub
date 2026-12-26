import { describe, it, expect, beforeEach, vi } from "vitest";
import { act } from "react";
import { useAppStore } from "@/store/appStore";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { PanelNode } from "@/types/terminal";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { outcomeSurfaceShowing } from "./outcomeSurface";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

/** The panel tree the composed layout reports, when a test sets one. */
const layout = vi.hoisted(() => ({ root: null as PanelNode | null }));

vi.mock("@/store/layoutHelpers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/store/layoutHelpers")>();
  return {
    ...actual,
    getComposedLayout: (state: Parameters<typeof actual.getComposedLayout>[0]) => {
      const composed = actual.getComposedLayout(state);
      return layout.root ? { ...composed, rootPanel: layout.root } : composed;
    },
  };
});

setupAgentsRegion();

/** One panel holding `tabIds`, `active` in front. */
function panel(tabIds: string[], active: string): PanelNode {
  return {
    type: "leaf",
    id: "p1",
    tabs: tabIds.map((id) => ({ id })) as never,
    activeTabId: active,
  };
}

function agent(connectionState: RemoteAgentDefinition["connectionState"]): void {
  act(() => {
    seedAgentsRegion({
      remoteAgents: [
        { id: "a", name: "box", connectionState, config: {} },
      ] as unknown as RemoteAgentDefinition[],
    });
  });
}

/** Another view than Connections shows: the agent's row is off screen. */
function rowOffScreen(): void {
  useAppStore.setState({ sidebarView: "services", sidebarCollapsed: false });
}

describe("outcomeSurfaceShowing — say each outcome once (#9169)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false });
    useAgentSetupStatus.setState({ phases: {}, failures: {}, tabs: {} });
    layout.root = null;
  });

  describe("a failed setup", () => {
    function failedTab(tabId: string): void {
      useAgentSetupStatus.getState().registerSetupTab(tabId, {
        agentId: "a",
        agentName: "box",
        sessionId: "s1",
        reportsExit: false,
      });
      useAgentSetupStatus.getState().applyProgress("a", "failed", "why", "s1");
    }

    it("shows while its setup tab is the active tab of its panel", () => {
      rowOffScreen();
      failedTab("t1");
      layout.root = panel(["t0", "t1"], "t1");
      expect(outcomeSurfaceShowing("setup", "a")).toBe(true);
    });

    it("is off screen while another tab of the panel is in front", () => {
      rowOffScreen();
      failedTab("t1");
      layout.root = panel(["t0", "t1"], "t0");
      expect(outcomeSurfaceShowing("setup", "a")).toBe(false);
    });

    it("is off screen while another panel is maximized", () => {
      rowOffScreen();
      failedTab("t1");
      layout.root = panel(["t1"], "t1");
      useAppStore.setState({ zoomedTabId: "t9" });
      expect(outcomeSurfaceShowing("setup", "a")).toBe(false);
    });

    it("shows while the agent's row in Connections says Setup failed (#9168)", () => {
      useAgentSetupStatus.getState().applyProgress("a", "failed", "why");
      expect(useAgentSetupStatus.getState().phases.a).toBe("failed");
      expect(outcomeSurfaceShowing("setup", "a")).toBe(true);
      rowOffScreen();
      expect(outcomeSurfaceShowing("setup", "a")).toBe(false);
    });

    it("is off screen in a hidden window", () => {
      useAgentSetupStatus.getState().applyProgress("a", "failed", "why");
      const spy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      expect(outcomeSurfaceShowing("setup", "a")).toBe(false);
      spy.mockRestore();
    });
  });

  describe("a refused update", () => {
    function refuse(version = "0.4.0"): void {
      useAppStore.getState().setAgentUpdateAvailable("a", {
        currentVersion: "0.3.0",
        availableVersion: "0.4.0",
        staged: true,
      });
      useAppStore.getState().setAgentUpdateRefused("a", { version, kind: "signature" });
    }

    it("shows while the connected agent's strip in Connections shows the refusal", () => {
      agent("connected");
      refuse();
      expect(outcomeSurfaceShowing("update", "a")).toBe(true);
      rowOffScreen();
      expect(outcomeSurfaceShowing("update", "a")).toBe(false);
    });

    it("is off screen when the strip does not show that refusal", () => {
      agent("connected");
      refuse("0.2.0");
      expect(outcomeSurfaceShowing("update", "a")).toBe(false);
      refuse();
      useAppStore.getState().dismissAgentUpdate("a");
      expect(outcomeSurfaceShowing("update", "a")).toBe(false);
    });

    it("is off screen while the agent is not connected: the strip shows only then", () => {
      agent("disconnected");
      refuse();
      expect(outcomeSurfaceShowing("update", "a")).toBe(false);
    });
  });
});
