import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RestorePrompt } from "@/utils/restoreMode";

const state = {
  restorePrompt: null as RestorePrompt | null,
  clearLastSession: vi.fn(async () => {}),
  restoreLastSession: vi.fn(async () => true),
  promptRestore: vi.fn(async () => {}),
};

vi.mock("./appStore", () => ({ useAppStore: { getState: () => state } }));
vi.mock("./connectionsBridge", () => ({ currentConnectionsView: () => ({ connections: [] }) }));
vi.mock("@/services/lastSessionApi", () => ({ loadLastSession: vi.fn() }));
vi.mock("@/utils/restoreMode", () => ({ summarizeLastSession: vi.fn() }));

import { loadLastSession } from "@/services/lastSessionApi";
import { summarizeLastSession } from "@/utils/restoreMode";
import type { LastSession } from "@/types/lastSession";
import { useStartupRestoreStore } from "@/utils/startupRestore";
import { runStartupRestore } from "./startupRestoreRun";

const SESSION = { tabGroups: [{}] } as unknown as LastSession;
const PROMPT: RestorePrompt = {
  tabCount: 3,
  tabs: [
    { title: "a", typeLabel: "Local" },
    { title: "b", typeLabel: "Local" },
    { title: "c", typeLabel: "Local" },
  ],
};

describe("runStartupRestore records what became of the tabs (#8573)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.restorePrompt = null;
    state.restoreLastSession.mockResolvedValue(true);
    vi.mocked(loadLastSession).mockResolvedValue(SESSION);
    vi.mocked(summarizeLastSession).mockResolvedValue(PROMPT);
    useStartupRestoreStore.setState({ outcome: null });
  });

  const outcome = () => useStartupRestoreStore.getState().outcome;

  it("never: clears the stored tabs and counts them as not reopened", async () => {
    await runStartupRestore("never", false);
    expect(state.clearLastSession).toHaveBeenCalledTimes(1);
    expect(outcome()).toEqual({ kind: "notReopened", tabCount: 3 });
  });

  it("never with nothing stored: none", async () => {
    vi.mocked(loadLastSession).mockResolvedValue(null);
    await runStartupRestore("never", false);
    expect(outcome()).toEqual({ kind: "none" });
  });

  it("always: reopens the tabs and counts them", async () => {
    await runStartupRestore("always", false);
    expect(state.restoreLastSession).toHaveBeenCalledTimes(1);
    expect(outcome()).toEqual({ kind: "reopened", tabCount: 3 });
  });

  it("always, but the restore failed: none", async () => {
    state.restoreLastSession.mockResolvedValue(false);
    await runStartupRestore("always", false);
    expect(outcome()).toEqual({ kind: "none" });
  });

  it("ask: counts the tabs the prompt offers", async () => {
    state.promptRestore.mockImplementation(async () => {
      state.restorePrompt = PROMPT;
    });
    await runStartupRestore("ask", false);
    expect(outcome()).toEqual({ kind: "asked", tabCount: 3 });
  });

  it("ask with nothing to offer: none", async () => {
    state.promptRestore.mockImplementation(async () => {});
    await runStartupRestore("ask", false);
    expect(outcome()).toEqual({ kind: "none" });
  });

  it("a workspace from the command line wins: nothing restored", async () => {
    await runStartupRestore("always", true);
    expect(state.restoreLastSession).not.toHaveBeenCalled();
    expect(outcome()).toEqual({ kind: "none" });
  });
});
