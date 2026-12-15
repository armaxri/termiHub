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
import { layoutState } from "@/test/layoutState";

describe("terminal spawn error state", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("setTerminalSpawnError sets an error for a tab", () => {
    useAppStore.getState().setTerminalSpawnError("tab-1", "Connection refused");
    expect(useAppStore.getState().terminalSpawnErrors["tab-1"]).toBe("Connection refused");
  });

  it("setTerminalSpawnError with null clears the error", () => {
    useAppStore.getState().setTerminalSpawnError("tab-1", "some error");
    useAppStore.getState().setTerminalSpawnError("tab-1", null);
    expect(useAppStore.getState().terminalSpawnErrors["tab-1"]).toBeUndefined();
  });

  it("retryTerminalSpawn clears error and increments counter", () => {
    useAppStore.getState().setTerminalSpawnError("tab-1", "timeout");
    useAppStore.getState().retryTerminalSpawn("tab-1");
    expect(useAppStore.getState().terminalSpawnErrors["tab-1"]).toBeUndefined();
    expect(useAppStore.getState().terminalRetryCounters["tab-1"]).toBe(1);
  });

  it("retryTerminalSpawn increments counter on each call", () => {
    useAppStore.getState().retryTerminalSpawn("tab-1");
    useAppStore.getState().retryTerminalSpawn("tab-1");
    expect(useAppStore.getState().terminalRetryCounters["tab-1"]).toBe(2);
  });

  // ── reconnectTerminal ────────────────────────────────────────────────────────

  it("reconnectTerminal arms a fresh connect deadline for the retry", () => {
    // The connecting overlay is sourced from the region now (#2205 PR-B); the
    // surviving synchronous signal is the fresh wall-clock connect deadline.
    useAppStore.getState().reconnectTerminal("tab-1");
    expect(useAppStore.getState().terminalConnectDeadline["tab-1"]?.kind).toBe("connecting");
  });

  // The exited / disconnect-error state is region-only now (#2625): it clears when
  // the fresh connect dispatches `session.connect`, not via `reconnectTerminal`
  // itself, so those slice-clear assertions are gone. `reconnectTerminal` still
  // clears the per-client spawn-error flag.
  it("reconnectTerminal clears terminalSpawnErrors so stale errors do not surface", () => {
    useAppStore.getState().setTerminalSpawnError("tab-1", "stale error");
    useAppStore.getState().reconnectTerminal("tab-1");
    expect(useAppStore.getState().terminalSpawnErrors["tab-1"]).toBeUndefined();
  });

  it("reconnectTerminal increments terminalRetryCounters to trigger Terminal effect re-run", () => {
    useAppStore.getState().reconnectTerminal("tab-1");
    expect(useAppStore.getState().terminalRetryCounters["tab-1"]).toBe(1);
    useAppStore.getState().setTerminalExited("tab-1");
    useAppStore.getState().reconnectTerminal("tab-1");
    expect(useAppStore.getState().terminalRetryCounters["tab-1"]).toBe(2);
  });

  it("closeTab removes spawn error and retry counter", () => {
    const store = layoutState();
    // Add a terminal tab via addTab so we have a valid panelId
    const panelId = store.activePanelId!;
    store.addTab("Test", "local");
    const rootPanel = layoutState().rootPanel;
    const leafTabs = rootPanel.type === "leaf" ? rootPanel.tabs : [];
    const tab = leafTabs.length > 0 ? leafTabs[leafTabs.length - 1] : null;
    expect(tab).not.toBeNull();

    useAppStore.getState().setTerminalSpawnError(tab!.id, "error");
    useAppStore.getState().retryTerminalSpawn(tab!.id);
    useAppStore.getState().setTerminalSpawnError(tab!.id, "error again");

    useAppStore.getState().closeTab(tab!.id, panelId);

    expect(useAppStore.getState().terminalSpawnErrors[tab!.id]).toBeUndefined();
    expect(useAppStore.getState().terminalRetryCounters[tab!.id]).toBeUndefined();
  });
});

describe("start container and connect (#6993)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("retries the connect with the one-shot start flag armed", () => {
    useAppStore
      .getState()
      .setTerminalSpawnError("t1", "Container 'web' is not running", "not-running");
    useAppStore.getState().startContainerAndConnect("t1");
    const state = useAppStore.getState();
    expect(state.terminalStartContainerOnConnect.t1).toBe(true);
    expect(state.terminalSpawnErrors.t1).toBeUndefined();
    expect(state.terminalRetryCounters.t1).toBe(1);
  });

  it("a plain Retry connects without starting the container", () => {
    useAppStore.getState().startContainerAndConnect("t1");
    useAppStore.getState().retryTerminalSpawn("t1");
    const state = useAppStore.getState();
    expect(state.terminalStartContainerOnConnect.t1).toBeUndefined();
    expect(state.terminalRetryCounters.t1).toBe(2);
  });
});
