/**
 * Stopping an agent-side reconnect keeps the session-end strip (#7622).
 *
 * An agent-hosted serial tab waiting for its device runs its reconnect loop on
 * the agent (#5396). Stop reconnecting closes that agent session, and the
 * close's exit reads as a user kill, which dropped the tab straight into view
 * mode: the serial tab then showed the one-line view-mode banner, while an SSH
 * or telnet tab whose reconnect was stopped shows the "Session ended" strip
 * with its cause line and x. The stopped agent loop now keeps that strip too.
 */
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

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

import { useAppStore } from "./appStore";
import { ensureSessionSubscribed } from "./sessionBridge";
import {
  installSessionLifecycleHarness,
  reconnecting,
} from "@/test/sessionLifecycleRegionTestHarness";

const harness = installSessionLifecycleHarness();
const TAB = "serial-tab";
const WAITING = { phase: "waiting" as const, attempt: 1, delayMs: 1000 };

describe("stopping a reconnect keeps the session-end strip (#7622)", () => {
  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState());
    await ensureSessionSubscribed();
  });

  it("the exit after stopping an agent's reconnect does not enter view mode", () => {
    harness.transport.setSession(TAB, { ...reconnecting(WAITING), agentReconnect: true });
    useAppStore.getState().cancelAutoReconnect(TAB);
    expect(harness.transport.dispatched.map((i) => i.kind)).toContain("session.cancelReconnect");

    // The agent session the Stop closed reports its exit as a user kill.
    useAppStore.getState().setTerminalExited(TAB, { code: null, reason: "killed" });

    const state = useAppStore.getState();
    expect(state.terminalViewMode[TAB]).toBeUndefined();
    // One-shot: a later user kill of the tab goes to view mode as before.
    expect(state.terminalReconnectStopped[TAB]).toBeUndefined();
    useAppStore.getState().setTerminalExited(TAB, { code: null, reason: "killed" });
    expect(useAppStore.getState().terminalViewMode[TAB]).toBe(true);
  });

  it("a user kill without a stopped agent reconnect still enters view mode (#1121)", () => {
    harness.transport.setSession(TAB, reconnecting(WAITING));
    useAppStore.getState().cancelAutoReconnect(TAB);
    expect(useAppStore.getState().terminalReconnectStopped[TAB]).toBeUndefined();
    useAppStore.getState().setTerminalExited(TAB, { code: null, reason: "killed" });
    expect(useAppStore.getState().terminalViewMode[TAB]).toBe(true);
  });

  it("a reconnect clears the stop mark", () => {
    harness.transport.setSession(TAB, { ...reconnecting(WAITING), agentReconnect: true });
    useAppStore.getState().cancelAutoReconnect(TAB);
    expect(useAppStore.getState().terminalReconnectStopped[TAB]).toBe(true);
    useAppStore.getState().reconnectTerminal(TAB);
    expect(useAppStore.getState().terminalReconnectStopped[TAB]).toBeUndefined();
  });
});
