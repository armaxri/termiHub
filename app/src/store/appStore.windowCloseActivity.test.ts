/**
 * Closing a window counts running programs apart from idle sessions (#6805),
 * from the shells' OSC 133 marks or the local foreground probe (#6804), and
 * under "Only when a program is running" a window whose sessions all sit idle
 * closes without the dialog, like a group of idle tabs (#6751). Unknown
 * activity still asks.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ForegroundProgram } from "@/types/generated/ForegroundProgram";

const closeTerminal = vi.fn();
const foreground = vi.fn<(sessionId: string) => Promise<ForegroundProgram | null>>();
vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    closeTerminal: (...args: unknown[]) => closeTerminal(...args),
    detachPersistentTab: vi.fn(() => Promise.resolve()),
    cancelConnecting: vi.fn(() => Promise.resolve(true)),
    sessionForegroundProgram: (id: string) => foreground(id),
  };
});

import { useAppStore } from "./appStore";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import {
  registerCommandMarkTracker,
  type CommandActivity,
  type CommandMarkTracker,
} from "@/services/commandMarks";
import type { WindowInfo } from "@/types/window";
import { ensureSessionSubscribed } from "@/store/sessionBridge";
import {
  flushSessionRegion,
  idleReconnect,
  installSessionLifecycleHarness,
  reconnecting,
} from "@/test/sessionLifecycleRegionTestHarness";

setupSettingsRegion();
const harness = installSessionLifecycleHarness();

const OTHERS: WindowInfo[] = [{ label: "win-1" }];
const IDLE: ForegroundProgram = { isShell: true, name: "zsh" };
const MAKE: ForegroundProgram = { isShell: false, name: "make" };

const unregister: Array<() => void> = [];
function shellReports(tabId: string, activity: CommandActivity) {
  const tracker = { commandActivity: () => activity } as unknown as CommandMarkTracker;
  unregister.push(registerCommandMarkTracker(tabId, tracker));
}

function seedTab(title: string, sessionId: string, connectionType = "local", extra = {}): string {
  return useAppStore.getState().addTab(title, connectionType, undefined, { sessionId, ...extra });
}

const store = () => useAppStore.getState();

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  seedSettings({ closeLiveSessionConfirm: "running" });
  closeTerminal.mockReset().mockResolvedValue(undefined);
  foreground.mockReset().mockResolvedValue(null);
});

afterEach(() => {
  while (unregister.length > 0) unregister.pop()?.();
});

describe("prepareWindowClose — running programs apart from idle sessions (#6805)", () => {
  it("lists one build running and two idle prompts", async () => {
    // One shell reports through its marks, the others through the probe.
    const build = seedTab("build", "s-build", "ssh");
    shellReports(build, { state: "running", command: "make" });
    seedTab("idle-1", "s-idle-1");
    seedTab("idle-2", "s-idle-2");
    foreground.mockResolvedValue(IDLE);

    expect(await store().prepareWindowClose(OTHERS)).toBe("prompt");
    const rows = store().pendingWindowClose?.sessions ?? [];
    expect(rows.map((r) => [r.title, r.activity])).toEqual([
      ["build", { state: "running", program: "make" }],
      ["idle-1", { state: "idle" }],
      ["idle-2", { state: "idle" }],
    ]);
    expect(closeTerminal).not.toHaveBeenCalled();
  });

  it("names a running program the probe found", async () => {
    seedTab("build", "s-build");
    foreground.mockResolvedValue(MAKE);
    expect(await store().prepareWindowClose(OTHERS)).toBe("prompt");
    expect(store().pendingWindowClose?.sessions[0].activity).toEqual({
      state: "running",
      program: "make",
    });
  });

  it("closes a window of idle prompts without the dialog, ending them", async () => {
    seedTab("idle-1", "s-idle-1");
    const marked = seedTab("idle-2", "s-idle-2", "ssh");
    shellReports(marked, { state: "idle" });
    foreground.mockResolvedValue(IDLE);

    expect(await store().prepareWindowClose(OTHERS)).toBe("proceed");
    expect(store().pendingWindowClose).toBeNull();
    expect(closeTerminal).toHaveBeenCalledWith("s-idle-1");
    expect(closeTerminal).toHaveBeenCalledWith("s-idle-2");
  });

  it("still asks when one session's activity is unknown", async () => {
    seedTab("idle", "s-idle");
    seedTab("remote", "s-remote", "ssh"); // no marks, not probeable
    foreground.mockResolvedValue(IDLE);
    expect(await store().prepareWindowClose(OTHERS)).toBe("prompt");
    expect(store().pendingWindowClose?.sessions.map((r) => r.activity?.state)).toEqual([
      "idle",
      "unknown",
    ]);
  });

  it("still asks when the probe cannot tell", async () => {
    seedTab("plain", "s-plain");
    expect(await store().prepareWindowClose(OTHERS)).toBe("prompt");
  });

  it.each(["always", "pointer", "shortcut", "never"] as const)(
    "asks for idle prompts under '%s', as before",
    async (choice) => {
      seedSettings({ closeLiveSessionConfirm: choice });
      seedTab("idle", "s-idle");
      foreground.mockResolvedValue(IDLE);
      expect(await store().prepareWindowClose(OTHERS)).toBe("prompt");
      expect(closeTerminal).not.toHaveBeenCalled();
    }
  );

  it("does not probe or classify a persistent session, which only detaches", async () => {
    seedTab("agent", "s-agent", "local", { persistentConnectionId: "p1" });
    expect(await store().prepareWindowClose(OTHERS)).toBe("proceed");
    expect(foreground).not.toHaveBeenCalled();
  });

  it("the quit names what the marks tell, without a probe", () => {
    const build = seedTab("build", "s-build");
    shellReports(build, { state: "running", command: "cargo" });
    expect(store().prepareAppQuit()).toBe("prompt");
    expect(store().pendingWindowClose?.sessions[0].activity).toEqual({
      state: "running",
      program: "cargo",
    });
    expect(foreground).not.toHaveBeenCalled();
  });
});

describe("prepareWindowClose — reconnecting tabs (#8643)", () => {
  it("leaves a reconnecting SSH tab out and asks for a reconnecting agent session", async () => {
    const dropped = seedTab("Build Box", "s-drop", "ssh");
    shellReports(dropped, { state: "running", command: "tail" });
    const agent = useAppStore
      .getState()
      .addTab(
        "agent shell",
        "remote-session",
        { type: "remote-session", config: { agentId: "a1", sessionType: "shell" } },
        { sessionId: "s-agent" }
      );
    shellReports(agent, { state: "running", command: "tail" });
    void ensureSessionSubscribed();
    harness.transport.setSession(
      dropped,
      reconnecting({ phase: "waiting", attempt: 1, delayMs: 30_000 })
    );
    harness.transport.setSession(agent, reconnecting(idleReconnect()));
    await flushSessionRegion();

    expect(await store().prepareWindowClose(OTHERS)).toBe("prompt");
    const rows = store().pendingWindowClose?.sessions ?? [];
    expect(rows.map((r) => [r.title, r.outcome, r.activity])).toEqual([
      ["agent shell", "terminate", { state: "unknown" }],
    ]);
  });

  it("closes without asking when the only session is a reconnecting SSH tab", async () => {
    const dropped = seedTab("Build Box", "s-drop", "ssh");
    shellReports(dropped, { state: "running", command: "tail" });
    void ensureSessionSubscribed();
    harness.transport.setSession(
      dropped,
      reconnecting({ phase: "waiting", attempt: 1, delayMs: 30_000 })
    );
    await flushSessionRegion();
    expect(await store().prepareWindowClose(OTHERS)).toBe("proceed");
    // The dropped link is still torn down, without asking.
    expect(closeTerminal).toHaveBeenCalledWith("s-drop");
  });
});
