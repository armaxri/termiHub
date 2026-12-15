import { describe, it, expect, beforeEach, vi } from "vitest";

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

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
}));

import { useAppStore } from "./appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";

/**
 * Terminal tab actions on the store: open (addTab), close (closeTab) and
 * activate (setActiveTab). Moved here from the orphaned app/src/hooks/useTerminal.test.ts
 * (the useTerminal hook was removed in 2c77e62a9).
 */
describe("appStore — terminal tab actions", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
  });

  describe("addTab", () => {
    it("adds a new tab to the active panel", () => {
      const { addTab, rootPanel } = layoutState();
      const leaves = getAllLeaves(rootPanel);
      expect(leaves[0].tabs).toHaveLength(0);

      addTab("SSH - pi.local", "ssh");

      const updatedLeaves = getAllLeaves(layoutState().rootPanel);
      expect(updatedLeaves[0].tabs).toHaveLength(1);
      expect(updatedLeaves[0].tabs[0].title).toBe("SSH - pi.local");
    });

    it("tab has the correct connection type", () => {
      useAppStore.getState().addTab("Local Shell", "local");

      const leaves = getAllLeaves(layoutState().rootPanel);
      const tab = leaves[0].tabs[0];
      expect(tab.connectionType).toBe("local");
    });

    it("multiple calls add multiple tabs", () => {
      useAppStore.getState().addTab("Tab 1", "local");
      useAppStore.getState().addTab("Tab 2", "local");
      useAppStore.getState().addTab("Tab 3", "ssh");

      const leaves = getAllLeaves(layoutState().rootPanel);
      expect(leaves[0].tabs).toHaveLength(3);
    });
  });

  describe("closeTab", () => {
    it("removes the specified tab from the panel", () => {
      const { addTab } = layoutState();
      addTab("To Close", "local");

      const leaves1 = getAllLeaves(layoutState().rootPanel);
      const tabId = leaves1[0].tabs[0].id;
      const panelId = leaves1[0].id;

      useAppStore.getState().closeTab(tabId, panelId);

      const leaves2 = getAllLeaves(layoutState().rootPanel);
      expect(leaves2[0].tabs).toHaveLength(0);
    });

    it("does not affect other tabs when closing one", () => {
      useAppStore.getState().addTab("Keep", "local");
      useAppStore.getState().addTab("Close", "local");

      const leaves = getAllLeaves(layoutState().rootPanel);
      const closeTab = leaves[0].tabs[1];

      useAppStore.getState().closeTab(closeTab.id, leaves[0].id);

      const remaining = getAllLeaves(layoutState().rootPanel);
      expect(remaining[0].tabs).toHaveLength(1);
      expect(remaining[0].tabs[0].title).toBe("Keep");
    });
  });

  describe("setActiveTab", () => {
    it("sets the active tab in the panel", () => {
      useAppStore.getState().addTab("Tab A", "local");
      useAppStore.getState().addTab("Tab B", "local");

      const leaves = getAllLeaves(layoutState().rootPanel);
      const tabA = leaves[0].tabs[0];
      const tabB = leaves[0].tabs[1];

      // Tab B is active by default (last added)
      expect(leaves[0].activeTabId).toBe(tabB.id);

      useAppStore.getState().setActiveTab(tabA.id, leaves[0].id);

      const updatedLeaves = getAllLeaves(layoutState().rootPanel);
      expect(updatedLeaves[0].activeTabId).toBe(tabA.id);
    });
  });
});
