import { describe, it, expect, beforeEach, vi } from "vitest";

// Mock service modules before importing the store.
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

const openWindow = vi.fn();
const sendHandoffToWindow = vi.fn();
const claimSession = vi.fn();
const releaseSession = vi.fn();
const takePendingHandoffs = vi.fn();

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(() => Promise.resolve()),
  sftpListDir: vi.fn(() => Promise.resolve([])),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  openWindow: (...args: unknown[]) => openWindow(...args),
  sendHandoffToWindow: (...args: unknown[]) => sendHandoffToWindow(...args),
  claimSession: (...args: unknown[]) => claimSession(...args),
  releaseSession: (...args: unknown[]) => releaseSession(...args),
  takePendingHandoffs: (...args: unknown[]) => takePendingHandoffs(...args),
}));

const dispatchTransferIntentBestEffort = vi.fn();
vi.mock("@/store/transfersBridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/store/transfersBridge")>()),
  dispatchTransferIntentBestEffort: (...args: unknown[]) =>
    dispatchTransferIntentBestEffort(...args),
}));

import { useAppStore } from "./appStore";
import { getAllLeaves } from "@/utils/panelTree";
import type { TabHandoffRecord } from "@/types/window";
import { layoutState } from "@/test/layoutState";

/**
 * Transfer ownership across a window move (#2229, region-authoritative).
 *
 * Transfer rows live in the shared, authoritative `transfers` region since #2229,
 * so they are **not carried** across the window boundary — every window already
 * sees the same rows. Since #9440 `appStore` keeps no per-window transfer state
 * either, so a hand-off neither releases nor re-adopts anything: these tests pin
 * that the move leaves the region alone and leaves no transfer state behind.
 */

/** Seed one live terminal tab (with a backend session id) and return its ids. */
function seedLiveTab(sessionId: string): { tabId: string; panelId: string } {
  useAppStore.getState().addTab("bash", "local");
  const leaf = getAllLeaves(layoutState().rootPanel)[0];
  const tabId = leaf.tabs[0].id;
  useAppStore.getState().setTabSessionId(tabId, sessionId);
  return { tabId, panelId: leaf.id };
}

/** Whether the store holds any of the retired per-window transfer state. */
function expectNoTransferState(): void {
  const state = useAppStore.getState() as unknown as Record<string, unknown>;
  expect(state).not.toHaveProperty("transfers");
  expect(state).not.toHaveProperty("releasedTransferSessions");
}

describe("appStore — transfers follow a moved tab through the shared region (#1951 / #2229)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    openWindow.mockReset();
    sendHandoffToWindow.mockReset();
    claimSession.mockReset();
    releaseSession.mockReset();
    takePendingHandoffs.mockReset();
    dispatchTransferIntentBestEffort.mockReset();
    openWindow.mockResolvedValue("win-1");
    sendHandoffToWindow.mockResolvedValue(undefined);
    claimSession.mockResolvedValue(null);
    releaseSession.mockResolvedValue(true);
    takePendingHandoffs.mockResolvedValue([]);
  });

  describe("source side — moveTabToWindow", () => {
    it("carries no queue rows in the hand-off record (the region is shared)", async () => {
      const { tabId, panelId } = seedLiveTab("sess-1");

      await useAppStore.getState().moveTabToWindow(tabId, panelId, { kind: "new" });

      const record = openWindow.mock.calls[0][0] as TabHandoffRecord;
      // The `transfers` field was removed from the hand-off envelope entirely.
      expect((record.tab as { transfers?: unknown }).transfers).toBeUndefined();
    });

    it("leaves the shared region alone and no transfer state behind (#9440)", async () => {
      const { tabId, panelId } = seedLiveTab("sess-1");

      await useAppStore.getState().moveTabToWindow(tabId, panelId, { kind: "new" });

      // The moved session's rows stay in the region for the destination to show.
      expect(dispatchTransferIntentBestEffort).not.toHaveBeenCalled();
      expectNoTransferState();
    });
  });

  describe("destination side — hydrateHandoffTab", () => {
    it("adopts the tab without seeding any per-window transfer state", () => {
      const record: TabHandoffRecord = {
        tab: {
          sessionId: "sess-1",
          title: "moved",
          connectionType: "ssh",
          contentType: "terminal",
          config: { type: "ssh", config: {} } as never,
        },
      };

      useAppStore.getState().hydrateHandoffTab(record);

      expect(dispatchTransferIntentBestEffort).not.toHaveBeenCalled();
      expectNoTransferState();
    });
  });

  describe("whole-window move — moveWindowSessionsToWindow", () => {
    it("builds a record per tab without carrying any queue rows", async () => {
      const { tabId } = seedLiveTab("sess-1");
      // Add a second live tab in a fresh panel/leaf.
      useAppStore.getState().addTab("bash", "local");
      const leaves = getAllLeaves(layoutState().rootPanel);
      const secondTab = leaves.flatMap((l) => l.tabs).find((t) => t.id !== tabId)!;
      useAppStore.getState().setTabSessionId(secondTab.id, "sess-2");

      await useAppStore.getState().moveWindowSessionsToWindow({ kind: "new" });

      const firstRecord = openWindow.mock.calls[0][0] as TabHandoffRecord;
      const restRecords = sendHandoffToWindow.mock.calls.map((c) => c[1] as TabHandoffRecord);
      for (const r of [firstRecord, ...restRecords]) {
        expect((r.tab as { transfers?: unknown }).transfers).toBeUndefined();
      }
      expect(dispatchTransferIntentBestEffort).not.toHaveBeenCalled();
    });
  });
});
