import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve("persisted-id")),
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
  sftpClose: vi.fn(() => Promise.resolve()),
  sftpListDir: vi.fn(() => Promise.resolve([])),
  sftpRealpath: vi.fn(() => Promise.resolve("/home/alice")),
  claimSession: vi.fn(() => Promise.resolve(null)),
  releaseSession: vi.fn(() => Promise.resolve(true)),
  listSessionOwners: vi.fn(() => Promise.resolve({})),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
}));

import { useAppStore } from "./appStore";
import { listSessionOwners } from "@/services/api";
import { onFrontendLog } from "@/utils/frontendLog";
import type { LogEntry } from "@/types/terminal";

/**
 * The session-ownership mirror (#1964). Transfer rows live in the shared
 * `transfers` region (#2229), so `appStore` keeps no transfer map of its own
 * (#9440); what remains here is the `session → window` map the tab bar and the
 * status bar read.
 */
describe("appStore — session ownership mirror (#1964)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  it("keeps no transient transfers map (#9440)", () => {
    const state = useAppStore.getState() as unknown as Record<string, unknown>;
    expect(state).not.toHaveProperty("transfers");
    expect(state).not.toHaveProperty("applyTransferProgress");
    expect(state).not.toHaveProperty("cancelTransfer");
    expect(state).not.toHaveProperty("releasedTransferSessions");
  });

  describe("setSessionOwners", () => {
    it("replaces the mirrored map with the snapshot", () => {
      useAppStore.setState({ sessionOwners: { "sess-old": "main" } });
      useAppStore.getState().setSessionOwners({ "sess-a": "win-1" });
      expect(useAppStore.getState().sessionOwners).toEqual({ "sess-a": "win-1" });
    });
  });

  describe("refreshSessionOwners", () => {
    it("mirrors the backend map", async () => {
      vi.mocked(listSessionOwners).mockResolvedValueOnce({ "sess-a": "win-1" });

      await useAppStore.getState().refreshSessionOwners();

      expect(useAppStore.getState().sessionOwners).toEqual({ "sess-a": "win-1" });
    });

    it("leaves the map unchanged when the backend refetch fails", async () => {
      useAppStore.setState({ sessionOwners: { "sess-a": "main" } });
      vi.mocked(listSessionOwners).mockRejectedValueOnce(new Error("ipc down"));

      const logged: LogEntry[] = [];
      const unsubscribe = onFrontendLog((e) => logged.push(e));
      try {
        await useAppStore.getState().refreshSessionOwners();
      } finally {
        unsubscribe();
      }

      expect(useAppStore.getState().sessionOwners).toEqual({ "sess-a": "main" });
      // A real IPC failure is no longer swallowed silently (#4333).
      expect(logged).toContainEqual(
        expect.objectContaining({ level: "WARN", message: expect.stringContaining("ipc down") })
      );
    });
  });
});
