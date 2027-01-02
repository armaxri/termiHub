/**
 * Session logging can be found and watched from termiHub (#8816, #8817):
 * the start and stop toasts name the transcript and lead to it, and a
 * transcript that stops being written is reported when it starts failing,
 * once, on every logging session, not only the active one.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "@/components/ui";
import { sessionLoggingStart, sessionLoggingStatus, sessionLoggingStop } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { setConnectionsViewForTest } from "@/store/connectionsBridge";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import type { SavedConnection } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";
import { useSessionLoggingStore } from "@/store/sessionLoggingState";
import { formatTimeOfDay } from "@/utils/formatters";
import { showFileInFolder } from "@/utils/showFileInFolder";
import { openEditorFile } from "@/utils/showTabInWindow";
import {
  applySessionLogStatus,
  sessionLogToastId,
  startSessionLogging,
  stopSessionLogging,
} from "./sessionLoggingActions";
import { SESSION_LOG_WATCH_INTERVAL_MS, useSessionLogWatch } from "./useSessionLogWatch";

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
vi.mock("@/utils/showFileInFolder", () => ({ showFileInFolder: vi.fn() }));
// One editor per file, in any window (#9257): covered in openEditorFileCallers.test.ts.
vi.mock("@/utils/showTabInWindow", () => ({ openEditorFile: vi.fn(() => Promise.resolve()) }));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendWarn: vi.fn() }));

const PATH = "/logs/sessions/web-20261225-120000.log";
const NAME = "“web-20261225-120000.log”";

type ToastOpts = {
  id?: string | number;
  testId?: string;
  description?: string;
  action?: { label: string; onClick: () => void };
  cancel?: { label: string; onClick: () => void };
  link?: { label: string; onClick: () => void };
};

function successOpts(call = 0): ToastOpts {
  return vi.mocked(toast.success).mock.calls[call][1] as ToastOpts;
}

function warningOpts(call = 0): ToastOpts {
  return vi.mocked(toast.warning).mock.calls[call][1] as ToastOpts;
}

type FailureSpec = ToastOpts & {
  title: string;
  reason?: unknown;
  next?: string;
  retry?: () => void;
};

function failureSpec(call = 0): FailureSpec {
  return vi.mocked(toast.failure).mock.calls[call][0] as FailureSpec;
}

beforeEach(() => {
  vi.clearAllMocks();
  useSessionLoggingStore.setState({ sessions: new Set(), info: new Map() });
  useAppStore.setState({ tabTerminalOptions: {} });
  vi.mocked(getAllTabsAcrossGroupTrees).mockReturnValue([]);
  setConnectionsViewForTest({ folders: [], connections: [] });
});

describe("starting and stopping (#8816)", () => {
  it("names the transcript on start and offers Show in folder as the link", async () => {
    vi.mocked(sessionLoggingStart).mockResolvedValue(PATH);
    await startSessionLogging("s1");

    expect(toast.success).toHaveBeenCalledWith(
      `Logging this session to ${NAME}`,
      expect.anything()
    );
    expect(successOpts().description).toBe(PATH);
    // The file-manager action has one place on every session-log toast (#10113).
    expect(successOpts().action).toBeUndefined();
    successOpts().link?.onClick();
    expect(showFileInFolder).toHaveBeenCalledWith(PATH, "web-20261225-120000.log");
    expect(useSessionLoggingStore.getState().info.get("s1")?.path).toBe(PATH);
  });

  it("names the saved transcript on stop, with Open and Show in folder", async () => {
    useSessionLoggingStore.getState().setStatus("s1", { path: PATH });
    vi.mocked(sessionLoggingStop).mockResolvedValue(PATH);

    await stopSessionLogging("s1");

    expect(toast.success).toHaveBeenCalledWith(`Saved the session log ${NAME}`, expect.anything());
    expect(successOpts().description).toBe(PATH);
    expect(successOpts().action?.label).toBe("Open");
    successOpts().action?.onClick();
    await vi.waitFor(() => expect(openEditorFile).toHaveBeenCalledWith(PATH, false));
    // Show in folder leads somewhere: the link, never the decline slot (#9110).
    expect(successOpts().cancel).toBeUndefined();
    successOpts().link?.onClick();
    expect(showFileInFolder).toHaveBeenCalledWith(PATH, "web-20261225-120000.log");
    expect(useSessionLoggingStore.getState().sessions.has("s1")).toBe(false);
    expect(useSessionLoggingStore.getState().info.has("s1")).toBe(false);
  });

  it("gives start, write failure and stop one toast id per session (#10113)", async () => {
    vi.mocked(sessionLoggingStart).mockResolvedValue(PATH);
    vi.mocked(sessionLoggingStop).mockResolvedValue(PATH);
    await startSessionLogging("s1");
    applySessionLogStatus("s1", { path: PATH, timestamps: false, writeError: "disk full" });
    await stopSessionLogging("s1");

    const id = sessionLogToastId("s1");
    expect(id).toBe("session-log-s1");
    expect(successOpts().id).toBe(id);
    expect(failureSpec().id).toBe(id);
    expect(warningOpts().id).toBe(id);
    expect(sessionLogToastId("s2")).not.toBe(id);
  });

  it("says nothing on stop when the session was not logging after all", async () => {
    vi.mocked(sessionLoggingStop).mockResolvedValue(null);
    await stopSessionLogging("s1");
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe("timestamps follow the tab's option (#10113)", () => {
  it("starts a manual log without timestamps by default, as a connection does", async () => {
    vi.mocked(sessionLoggingStart).mockResolvedValue(PATH);
    await startSessionLogging("s1", { tabId: "t1" });
    expect(sessionLoggingStart).toHaveBeenCalledWith("s1", undefined, false, undefined);
  });

  it("stamps each line when the tab's Timestamp each line is on", async () => {
    vi.mocked(sessionLoggingStart).mockResolvedValue(PATH);
    useAppStore.setState({ tabTerminalOptions: { t1: { logTimestamps: true } } });
    await startSessionLogging("s1", { tabId: "t1" });
    expect(sessionLoggingStart).toHaveBeenCalledWith("s1", undefined, true, undefined);
  });
});

describe("the transcript is named after the terminal (#10232)", () => {
  function tabOf(connectionId: string): TerminalTab {
    return { id: "t1", connectionId } as TerminalTab;
  }

  function saved(id: string, name: string): SavedConnection {
    return { id, name, config: { type: "local", config: {} } } as unknown as SavedConnection;
  }

  it("passes the tab's title, the name after a rename", async () => {
    vi.mocked(sessionLoggingStart).mockResolvedValue(PATH);
    await startSessionLogging("s1", { tabId: "t1", name: "api" });
    expect(sessionLoggingStart).toHaveBeenCalledWith("s1", undefined, false, "api");
  });

  it("falls back to the saved connection's name when the tab has no title", async () => {
    vi.mocked(sessionLoggingStart).mockResolvedValue(PATH);
    vi.mocked(getAllTabsAcrossGroupTrees).mockReturnValue([tabOf("c1")]);
    setConnectionsViewForTest({ folders: [], connections: [saved("c1", "Production database")] });
    await startSessionLogging("s1", { tabId: "t1", name: "  " });
    expect(sessionLoggingStart).toHaveBeenCalledWith("s1", undefined, false, "Production database");
  });

  it("leaves the name to the backend when neither is known", async () => {
    vi.mocked(sessionLoggingStart).mockResolvedValue(PATH);
    vi.mocked(getAllTabsAcrossGroupTrees).mockReturnValue([tabOf("gone")]);
    await startSessionLogging("s1", { tabId: "t1" });
    expect(sessionLoggingStart).toHaveBeenCalledWith("s1", undefined, false, undefined);
  });

  it("keeps two sessions' transcripts apart in the chip and the toasts", async () => {
    // The backend gives each session its own file, "-2" on a clash.
    const other = "/logs/sessions/web-20261225-120000-2.log";
    vi.mocked(sessionLoggingStart).mockResolvedValueOnce(PATH).mockResolvedValueOnce(other);
    await startSessionLogging("s1", { name: "web" });
    await startSessionLogging("s2", { name: "web" });
    const info = useSessionLoggingStore.getState().info;
    expect(info.get("s1")?.path).toBe(PATH);
    expect(info.get("s2")?.path).toBe(other);
    expect(vi.mocked(toast.success).mock.calls[1][0]).toBe(
      "Logging this session to “web-20261225-120000-2.log”"
    );
  });
});

describe("a start that fails (#10113)", () => {
  it("names the terminal, gives the reason and offers Try again", async () => {
    vi.mocked(sessionLoggingStart).mockRejectedValueOnce(new Error("no permission"));
    await startSessionLogging("s1", { tabId: "t1", name: "web" });

    expect(failureSpec()).toMatchObject({
      title: "Couldn't start logging “web”",
      id: sessionLogToastId("s1"),
      testId: "session-log-start-failed",
    });
    expect(String(failureSpec().reason)).toContain("no permission");

    // Try again starts it anew; the success replaces the failure in place.
    vi.mocked(sessionLoggingStart).mockResolvedValueOnce(PATH);
    failureSpec().retry?.();
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(successOpts().id).toBe(sessionLogToastId("s1"));
    expect(useSessionLoggingStore.getState().sessions.has("s1")).toBe(true);
  });
});

describe("a stop after writes failed (#10113)", () => {
  it("says output is missing, in the warning tone, with Open and Show in folder", async () => {
    vi.useFakeTimers();
    try {
      const at = new Date(2026, 11, 25, 12, 34, 0);
      vi.setSystemTime(at);
      applySessionLogStatus("s1", { path: PATH, timestamps: false });
      applySessionLogStatus("s1", { path: PATH, timestamps: false, writeError: "disk full" });
      vi.setSystemTime(new Date(2026, 11, 25, 13, 0, 0));
      // Writes recovered: the output printed meanwhile is still missing.
      applySessionLogStatus("s1", { path: PATH, timestamps: false });
      vi.mocked(sessionLoggingStop).mockResolvedValue(PATH);

      await stopSessionLogging("s1");

      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.warning).toHaveBeenCalledWith(
        `Saved the session log ${NAME}, with output missing from ${formatTimeOfDay(at)}`,
        expect.anything()
      );
      expect(warningOpts().description).toBe(PATH);
      expect(warningOpts().testId).toBe("session-log-saved");
      expect(warningOpts().action?.label).toBe("Open");
      warningOpts().link?.onClick();
      expect(showFileInFolder).toHaveBeenCalledWith(PATH, "web-20261225-120000.log");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("write errors as they happen (#8817)", () => {
  it("reports a failing transcript once, when it starts failing", () => {
    applySessionLogStatus("s1", { path: PATH, timestamps: true });
    expect(toast.failure).not.toHaveBeenCalled();

    applySessionLogStatus("s1", { path: PATH, timestamps: true, writeError: "disk full" });
    applySessionLogStatus("s1", { path: PATH, timestamps: true, writeError: "disk full" });
    expect(toast.failure).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.failure).mock.calls[0][0]).toMatchObject({
      title: `Couldn't write the session log ${NAME}`,
      reason: "disk full",
    });
    expect(useSessionLoggingStore.getState().info.get("s1")?.writeError).toBe("disk full");

    // Writes recover, then fail anew: reported again.
    applySessionLogStatus("s1", { path: PATH, timestamps: true });
    applySessionLogStatus("s1", { path: PATH, timestamps: true, writeError: "disk full" });
    expect(toast.failure).toHaveBeenCalledTimes(2);
  });

  it("offers Stop logging and Show in folder on the failure (#10113)", async () => {
    applySessionLogStatus("s1", { path: PATH, timestamps: false, writeError: "disk full" });
    expect(failureSpec().action?.label).toBe("Stop logging");
    expect(failureSpec().testId).toBe("session-log-write-failed");
    vi.mocked(sessionLoggingStop).mockResolvedValue(PATH);
    failureSpec().action?.onClick();
    expect(sessionLoggingStop).toHaveBeenCalledWith("s1");
    failureSpec().link?.onClick();
    expect(showFileInFolder).toHaveBeenCalledWith(PATH, "web-20261225-120000.log");
    // The stop says the saved log misses output, in place of the failure.
    await vi.waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    expect(warningOpts().id).toBe(sessionLogToastId("s1"));
  });

  it("watches every logging session without a tab switch", async () => {
    vi.useFakeTimers();
    try {
      useSessionLoggingStore.getState().setStatus("bg", { path: PATH });
      vi.mocked(sessionLoggingStatus).mockResolvedValue({
        path: PATH,
        timestamps: true,
        writeError: "No space left on device",
      });
      const Watch = () => {
        useSessionLogWatch();
        return null;
      };
      const root = createRoot(document.createElement("div"));
      act(() => root.render(createElement(Watch)));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(SESSION_LOG_WATCH_INTERVAL_MS);
      });
      expect(sessionLoggingStatus).toHaveBeenCalledWith("bg");
      expect(toast.failure).toHaveBeenCalledTimes(1);

      // Logging ended with the session: the mark goes, and the watch idles.
      vi.mocked(sessionLoggingStatus).mockResolvedValue(null);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SESSION_LOG_WATCH_INTERVAL_MS);
      });
      expect(useSessionLoggingStore.getState().sessions.has("bg")).toBe(false);
      vi.mocked(sessionLoggingStatus).mockClear();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SESSION_LOG_WATCH_INTERVAL_MS * 3);
      });
      expect(sessionLoggingStatus).not.toHaveBeenCalled();
      act(() => root.unmount());
    } finally {
      vi.useRealTimers();
    }
  });
});
