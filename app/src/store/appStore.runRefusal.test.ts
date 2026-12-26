/**
 * The one connected-terminal guard and its refusal (#9029). A typed-keys run on
 * one terminal goes through the same guard as every other run, so it never
 * types into a reconnecting or taken-over tab, and re-checks it before every
 * chunk. Every refusal names the terminal's state in its tab mark's words and
 * offers that state's action, plus Run on… for another terminal.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import type { Macro } from "@/types/macro";
import type { Workflow } from "@/types/workflow";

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

vi.mock("@/services/automationApi", () => ({
  listAutomations: vi.fn(() => Promise.resolve([])),
  saveAutomation: vi.fn((a: unknown) => Promise.resolve(a)),
  deleteAutomation: vi.fn(() => Promise.resolve()),
  listAutomationRuns: vi.fn(() => Promise.resolve([])),
  recordAutomationRun: vi.fn(() => Promise.resolve([])),
  clearAutomationRunHistory: vi.fn(() => Promise.resolve([])),
}));

import { useAppStore } from "./appStore";
import { seedLayoutState } from "@/test/layoutState";
import { registerTerminalInputInjector } from "@/services/macroPlayback";
import { toast } from "@/components/ui";
import {
  disconnected,
  evicted,
  failed,
  idleReconnect,
  installSessionLifecycleHarness,
  reconnecting,
  sessionLost,
} from "@/test/sessionLifecycleRegionTestHarness";
import { ensureSessionSubscribed } from "./sessionBridge";
import { RUN_AUTOMATION_AGAIN_EVENT } from "./slices/automationRunActions";

const macro = (id: string, steps: Macro["steps"]): Macro => ({
  id,
  name: `Macro ${id}`,
  description: "",
  tags: [],
  steps,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
});

const workflow = (id: string): Workflow => ({
  id,
  name: `Workflow ${id}`,
  description: "",
  tags: [],
  steps: [{ kind: "send-command", command: "ls" }],
  triggers: [{ kind: "manual" }],
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
});

/** A terminal tab "Bash 2" with a session, local unless `ssh`. */
function term(id: string, ssh = false): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: id === "t1" ? "Bash 2" : `term ${id}`,
    connectionType: ssh ? "ssh" : "local",
    contentType: "terminal",
    config: ssh ? { type: "ssh", config: {} } : { type: "local", config: {} },
    panelId: "leaf-1",
    isActive: id === "t1",
  };
}

function seedTabs(tabs: TerminalTab[]) {
  const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs, activeTabId: tabs[0].id };
  seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
}

/** The refusal toast's title and options, from the `toast.error` spy. */
function refusal() {
  const call = vi
    .mocked(toast.error)
    .mock.calls.find(([title]) => title.startsWith("Couldn't run"));
  expect(call).toBeDefined();
  const [title, opts] = call!;
  return { title, ...(opts ?? {}) };
}

describe("appStore — one connected-terminal guard and its refusal (#9029)", () => {
  const sessionHarness = installSessionLifecycleHarness();
  let injected: string[];

  beforeEach(async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    useAppStore.setState(useAppStore.getInitialState());
    injected = [];
    registerTerminalInputInjector(async (_tabId, data) => {
      injected.push(data);
      return true;
    });
    vi.spyOn(toast, "error");
    vi.spyOn(toast, "info");
    vi.spyOn(toast, "success");
    vi.spyOn(toast, "loading");
    await ensureSessionSubscribed();
    useAppStore.setState({ macros: [macro("m1", [{ data: "x", delayMs: 0 }])] });
  });

  afterEach(() => {
    registerTerminalInputInjector(null);
    vi.restoreAllMocks();
  });

  describe("a typed-keys run on one terminal", () => {
    it("is refused on a reconnecting tab, which it offers to show", async () => {
      seedTabs([term("t1")]);
      sessionHarness.transport.setSession(
        "t1",
        reconnecting({ phase: "waiting", attempt: 1, delayMs: 1000 })
      );

      const status = await useAppStore.getState().playMacro("m1", { targetTabId: "t1" });

      expect(status).toBeNull();
      expect(injected).toEqual([]);
      const r = refusal();
      expect(r.title).toBe("Couldn't run “Macro m1”");
      expect(r.description).toBe("Bash 2 is not connected: Reconnecting.");
      expect(r.action?.label).toBe("Show Bash 2");
      expect(r.link?.label).toBe("Run on…");
      // Run on… leads elsewhere: never the decline slot (#9123).
      expect(r.cancel).toBeUndefined();
    });

    it("is refused on a tab another termiHub took over, and offers Reclaim", async () => {
      seedTabs([term("t1")]);
      sessionHarness.transport.setSession("t1", evicted(undefined, "sess-t1"));
      const reclaimSession = vi.fn(() => Promise.resolve(true));
      useAppStore.setState({ reclaimSession });

      await useAppStore.getState().playMacro("m1", { targetTabId: "t1" });

      expect(injected).toEqual([]);
      const r = refusal();
      expect(r.description).toBe("Bash 2 is not connected: Taken over by another termiHub.");
      expect(r.action?.label).toBe("Reclaim");
      r.action?.onClick();
      expect(reclaimSession).toHaveBeenCalledWith("t1");
    });

    it("is refused on a tab another window took over, and reclaims it for this window", async () => {
      seedTabs([term("t1")]);
      useAppStore.setState({ windowLabel: "main" });
      useAppStore.getState().setSessionOwners({ "sess-t1": "win-2" });
      const reclaimWindowSession = vi.fn(() => Promise.resolve(true));
      useAppStore.setState({ reclaimWindowSession });

      await useAppStore.getState().playMacro("m1", { targetTabId: "t1" });

      expect(injected).toEqual([]);
      const r = refusal();
      expect(r.description).toBe("Bash 2 is not connected: Taken over by Window 2.");
      expect(r.action?.label).toBe("Reclaim");
      r.action?.onClick();
      expect(reclaimWindowSession).toHaveBeenCalledWith("sess-t1");
    });

    it("stops at the next chunk when the tab starts reconnecting mid-run", async () => {
      seedTabs([term("t1")]);
      useAppStore.setState({
        macros: [
          macro("m1", [
            { data: "a", delayMs: 0 },
            { data: "b", delayMs: 0 },
          ]),
        ],
      });
      registerTerminalInputInjector(async (_tabId, data) => {
        injected.push(data);
        sessionHarness.transport.setSession("t1", reconnecting(idleReconnect()));
        return true;
      });

      const status = await useAppStore.getState().playMacro("m1", { targetTabId: "t1" });

      expect(injected).toEqual(["a"]);
      expect(status).toBe("error");
      expect(toast.success).not.toHaveBeenCalled();
    });
  });

  describe("names each state and offers its action", () => {
    it.each([
      ["an ended local shell", disconnected(), false, "Session ended", "Restart"],
      ["an ended SSH session", disconnected(), true, "Session ended", "Reconnect"],
      ["a failed connection", failed("Connection refused"), true, "Connection failed", "Reconnect"],
      ["a lost session", sessionLost(), true, "Session lost", "Start new shell"],
    ])("%s", async (_name, life, ssh, word, label) => {
      seedTabs([term("t1", ssh)]);
      sessionHarness.transport.setSession("t1", life);
      const reconnectTerminal = vi.fn();
      const startFreshShellForTab = vi.fn();
      useAppStore.setState({ reconnectTerminal, startFreshShellForTab });

      await useAppStore.getState().playMacro("m1", { targetTabId: "t1" });

      const r = refusal();
      expect(r.description).toBe(`Bash 2 is not connected: ${word}.`);
      expect(r.action?.label).toBe(label);
      expect(r.link?.label).toBe("Run on…");
      r.action?.onClick();
      if (label === "Start new shell") expect(startFreshShellForTab).toHaveBeenCalledWith("t1");
      else expect(reconnectTerminal).toHaveBeenCalledWith("t1");
    });

    it("Run on… opens the run picker for the automation", async () => {
      seedTabs([term("t1")]);
      sessionHarness.transport.setSession("t1", disconnected());
      const asked = vi.fn();
      window.addEventListener(RUN_AUTOMATION_AGAIN_EVENT, asked);

      await useAppStore.getState().playMacro("m1", { targetTabId: "t1" });
      refusal().link?.onClick();

      window.removeEventListener(RUN_AUTOMATION_AGAIN_EVENT, asked);
      expect(asked).toHaveBeenCalledTimes(1);
      expect((asked.mock.calls[0][0] as CustomEvent).detail).toEqual({ automationId: "m1" });
    });
  });

  it("a step-by-step run says the same about a reconnecting tab", async () => {
    seedTabs([term("t1")]);
    sessionHarness.transport.setSession("t1", reconnecting(idleReconnect()));
    useAppStore.setState({ workflows: [workflow("w1")] });

    await useAppStore.getState().runWorkflow("w1", { targetTabId: "t1" });

    expect(injected).toEqual([]);
    const r = refusal();
    expect(r.title).toBe("Couldn't run “Workflow w1”");
    expect(r.description).toBe("Bash 2 is not connected: Reconnecting.");
    expect(r.action?.label).toBe("Show Bash 2");
  });

  it("a run on several terminals names each one's state", async () => {
    seedTabs([term("t1"), term("t2")]);
    sessionHarness.transport.setSession("t1", reconnecting(idleReconnect()));
    sessionHarness.transport.setSession("t2", evicted(undefined, "sess-t2"));

    await useAppStore.getState().playMacro("m1", { targetTabIds: ["t1", "t2"] });

    expect(injected).toEqual([]);
    const r = refusal();
    expect(r.description).toBe("None of the selected terminals are connected.");
    expect(r.details).toEqual(["Bash 2: Reconnecting", "term t2: Taken over by another termiHub"]);
    expect(r.action?.label).toBe("Run on…");
  });
});
