import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RestorePrompt } from "@/utils/restoreMode";

const state = {
  restorePrompt: null as RestorePrompt | null,
  clearLastSession: vi.fn(async () => {}),
  restoreLastSession: vi.fn(async () => true),
  promptRestore: vi.fn(async () => {}),
  deferRestorePrompt: vi.fn(),
};

vi.mock("./appStore", () => ({ useAppStore: { getState: () => state } }));
vi.mock("./connectionsBridge", () => ({ currentConnectionsView: () => ({ connections: [] }) }));
vi.mock("@/services/lastSessionApi", () => ({ loadLastSession: vi.fn() }));
vi.mock("@/utils/restoreMode", () => ({ summarizeLastSession: vi.fn() }));
vi.mock("@/services/api", () => ({
  getCrashReportNotice: vi.fn(),
  acknowledgeCrashReports: vi.fn(async () => {}),
}));
vi.mock("@/components/ui", () => ({ toast: { info: vi.fn() } }));
const settings = { showCrashReportNotice: undefined as boolean | undefined };
vi.mock("./settingsBridge", () => ({ currentSettingsView: () => settings }));

import { loadLastSession } from "@/services/lastSessionApi";
import { acknowledgeCrashReports, getCrashReportNotice } from "@/services/api";
import type { CrashReportNotice } from "@/types/diagnostics";
import { summarizeLastSession } from "@/utils/restoreMode";
import type { LastSession } from "@/types/lastSession";
import { useStartupRestoreStore } from "@/utils/startupRestore";
import { toast } from "@/components/ui";
import { ROOT_CRASH_RELOAD_KEY, resetRootCrashReloadForTests } from "@/utils/rootCrashReload";
import { runStartupRestore, skippedRestoreMessage } from "./startupRestoreRun";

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
    vi.mocked(getCrashReportNotice).mockResolvedValue(null);
    settings.showCrashReportNotice = undefined;
    window.sessionStorage.clear();
    resetRootCrashReloadForTests();
    useStartupRestoreStore.setState({
      outcome: null,
      crashedLastTime: false,
      askedAfterCrash: false,
    });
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

describe("runStartupRestore after a crash (#9369)", () => {
  const CRASH = { name: "crash-1.txt", path: "/x/crash-1.txt", total: 1 } as CrashReportNotice;

  beforeEach(() => {
    vi.clearAllMocks();
    state.restorePrompt = null;
    state.restoreLastSession.mockResolvedValue(true);
    state.promptRestore.mockImplementation(async () => {
      state.restorePrompt = PROMPT;
    });
    vi.mocked(loadLastSession).mockResolvedValue(SESSION);
    vi.mocked(summarizeLastSession).mockResolvedValue(PROMPT);
    vi.mocked(getCrashReportNotice).mockResolvedValue(CRASH);
    settings.showCrashReportNotice = undefined;
    useStartupRestoreStore.setState({
      outcome: null,
      crashedLastTime: false,
      askedAfterCrash: false,
    });
  });

  const store = () => useStartupRestoreStore.getState();

  it("always after a crash raises the prompt instead of reopening silently", async () => {
    await runStartupRestore("always", false);
    expect(state.restoreLastSession).not.toHaveBeenCalled();
    expect(state.promptRestore).toHaveBeenCalledTimes(1);
    expect(store().outcome).toEqual({ kind: "asked", tabCount: 3 });
    expect(store().askedAfterCrash).toBe(true);
  });

  it("ask after a crash is a plain ask, not an overridden always", async () => {
    await runStartupRestore("ask", false);
    expect(store().askedAfterCrash).toBe(false);
  });

  it("records the crash before the prompt is raised", async () => {
    let crashedAtPrompt: boolean | null = null;
    state.promptRestore.mockImplementation(async () => {
      crashedAtPrompt = useStartupRestoreStore.getState().crashedLastTime;
      state.restorePrompt = PROMPT;
    });
    await runStartupRestore("ask", false);
    expect(crashedAtPrompt).toBe(true);
  });

  it("records the crash even with the crash notice turned off, and marks it seen", async () => {
    settings.showCrashReportNotice = false;
    await runStartupRestore("ask", false);
    expect(store().crashedLastTime).toBe(true);
    // Nothing else acknowledges it when the notice is off, so one crash counts once.
    expect(acknowledgeCrashReports).toHaveBeenCalledTimes(1);
  });

  it("leaves acknowledging to the crash notice when it is shown", async () => {
    await runStartupRestore("ask", false);
    expect(store().crashedLastTime).toBe(true);
    expect(acknowledgeCrashReports).not.toHaveBeenCalled();
  });

  it("a failed crash check counts as no crash: always still reopens", async () => {
    vi.mocked(getCrashReportNotice).mockRejectedValue(new Error("boom"));
    await runStartupRestore("always", false);
    expect(store().crashedLastTime).toBe(false);
    expect(state.restoreLastSession).toHaveBeenCalledTimes(1);
  });
});

describe("runStartupRestore after Reload without reopening tabs (#9371)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.restorePrompt = null;
    vi.mocked(loadLastSession).mockResolvedValue(SESSION);
    vi.mocked(summarizeLastSession).mockResolvedValue(PROMPT);
    vi.mocked(getCrashReportNotice).mockResolvedValue(null);
    useStartupRestoreStore.setState({
      outcome: null,
      crashedLastTime: false,
      askedAfterCrash: false,
    });
    window.sessionStorage.clear();
    resetRootCrashReloadForTests();
    window.sessionStorage.setItem(
      ROOT_CRASH_RELOAD_KEY,
      JSON.stringify({ crashes: 2, skipRestore: true })
    );
  });

  it.each(["always", "ask", "never"] as const)(
    "%s: reopens nothing, keeps the stored session and says so",
    async (mode) => {
      await runStartupRestore(mode, false);
      expect(state.restoreLastSession).not.toHaveBeenCalled();
      expect(state.promptRestore).not.toHaveBeenCalled();
      expect(state.clearLastSession).not.toHaveBeenCalled();
      // Held like a put-off prompt: an empty layout save does not clear it.
      expect(state.deferRestorePrompt).toHaveBeenCalledTimes(1);
      expect(useStartupRestoreStore.getState().outcome).toEqual({ kind: "none" });
      expect(toast.info).toHaveBeenCalledWith(skippedRestoreMessage(3));
    }
  );

  it("says nothing when no tabs are stored", async () => {
    vi.mocked(loadLastSession).mockResolvedValue(null);
    await runStartupRestore("always", false);
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("skips only the one load", async () => {
    await runStartupRestore("always", false);
    resetRootCrashReloadForTests();
    await runStartupRestore("always", false);
    expect(state.restoreLastSession).toHaveBeenCalledTimes(1);
  });
});
