/**
 * An automatic log never fails silently (#10113): when a connection has
 * *Log session output* on and the start fails, a failure toast names the
 * terminal, says why and offers Try again, under the session's one log toast
 * id, the same surface a manual start failure uses.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { toast } from "@/components/ui";
import { sessionLoggingStart } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import type { TerminalTab } from "@/types/terminal";
import { useSessionLoggingStore } from "@/store/sessionLoggingState";
import { pushSessionLogging } from "./sessionAutoLogging";
import { sessionLogToastId } from "./sessionLoggingActions";

vi.mock("@/components/ui", () => ({
  toast: { success: vi.fn(), info: vi.fn(), failure: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/services/api", () => ({
  sessionLoggingStart: vi.fn(),
  sessionLoggingStop: vi.fn(),
  sessionLoggingStatus: vi.fn(),
}));
vi.mock("@/store/layoutSelectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/store/layoutSelectors")>()),
  getAllTabsAcrossGroupTrees: vi.fn(() => []),
}));
vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
  frontendWarn: vi.fn(),
  frontendError: vi.fn(),
}));

const PATH = "/logs/sessions/web-20261225-120000.log";

type FailureSpec = { title: string; reason?: unknown; retry?: () => void; id?: string };

beforeEach(() => {
  vi.clearAllMocks();
  useSessionLoggingStore.setState({ sessions: new Set(), info: new Map() });
  useAppStore.setState({
    tabTerminalOptions: { t1: { logToFile: true, logTimestamps: true } },
  });
});

describe("pushSessionLogging (#1960, #10113)", () => {
  it("starts quietly with the connection's timestamp option and marks the tab", async () => {
    vi.mocked(sessionLoggingStart).mockResolvedValue(PATH);
    await pushSessionLogging("t1", "s1");
    expect(sessionLoggingStart).toHaveBeenCalledWith("s1", undefined, true, undefined);
    expect(useSessionLoggingStore.getState().info.get("s1")?.path).toBe(PATH);
    // The tab mark names the automatic log; no toast for a start the user did not ask for.
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says so when the automatic start fails, with the reason and Try again", async () => {
    vi.mocked(sessionLoggingStart).mockRejectedValueOnce(new Error("no permission"));
    await pushSessionLogging("t1", "s1");

    expect(toast.failure).toHaveBeenCalledTimes(1);
    const spec = vi.mocked(toast.failure).mock.calls[0][0] as FailureSpec;
    expect(spec.title).toMatch(/^Couldn't start logging/);
    expect(String(spec.reason)).toContain("no permission");
    expect(spec.id).toBe(sessionLogToastId("s1"));
    expect(useSessionLoggingStore.getState().sessions.has("s1")).toBe(false);

    vi.mocked(sessionLoggingStart).mockResolvedValueOnce(PATH);
    spec.retry?.();
    await vi.waitFor(() => expect(useSessionLoggingStore.getState().sessions.has("s1")).toBe(true));
    expect(sessionLoggingStart).toHaveBeenLastCalledWith("s1", undefined, true, undefined);
  });

  it("names the transcript after the tab's current title (#10232)", async () => {
    vi.mocked(sessionLoggingStart).mockResolvedValue("/logs/sessions/db-20261225-120000.log");
    vi.mocked(getAllTabsAcrossGroupTrees).mockReturnValueOnce([
      { id: "t1", title: "db" } as TerminalTab,
    ]);
    await pushSessionLogging("t1", "s1");
    expect(sessionLoggingStart).toHaveBeenCalledWith("s1", undefined, true, "db");
  });

  it("does nothing for a connection that does not log", async () => {
    useAppStore.setState({ tabTerminalOptions: { t1: { logToFile: false } } });
    await pushSessionLogging("t1", "s1");
    expect(sessionLoggingStart).not.toHaveBeenCalled();
    expect(toast.failure).not.toHaveBeenCalled();
  });
});
