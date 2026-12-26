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
import { useSessionLoggingStore } from "@/store/sessionLoggingState";
import { showFileInFolder } from "@/utils/showFileInFolder";
import { openEditorFile } from "@/utils/showTabInWindow";
import {
  applySessionLogStatus,
  startSessionLogging,
  stopSessionLogging,
} from "./sessionLoggingActions";
import { SESSION_LOG_WATCH_INTERVAL_MS, useSessionLogWatch } from "./useSessionLogWatch";

vi.mock("@/components/ui", () => ({
  toast: { success: vi.fn(), info: vi.fn(), failure: vi.fn() },
}));
vi.mock("@/services/api", () => ({
  sessionLoggingStart: vi.fn(),
  sessionLoggingStop: vi.fn(),
  sessionLoggingStatus: vi.fn(),
}));
vi.mock("@/utils/showFileInFolder", () => ({ showFileInFolder: vi.fn() }));
// One editor per file, in any window (#9257): covered in openEditorFileCallers.test.ts.
vi.mock("@/utils/showTabInWindow", () => ({ openEditorFile: vi.fn(() => Promise.resolve()) }));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendWarn: vi.fn() }));

const PATH = "/logs/sessions/web-20261225-120000.log";
const NAME = "“web-20261225-120000.log”";

type ToastOpts = {
  description?: string;
  action?: { label: string; onClick: () => void };
  cancel?: { label: string; onClick: () => void };
  link?: { label: string; onClick: () => void };
};

function successOpts(call = 0): ToastOpts {
  return vi.mocked(toast.success).mock.calls[call][1] as ToastOpts;
}

beforeEach(() => {
  vi.clearAllMocks();
  useSessionLoggingStore.setState({ sessions: new Set(), info: new Map() });
});

describe("starting and stopping (#8816)", () => {
  it("names the transcript on start and offers Show in folder", async () => {
    vi.mocked(sessionLoggingStart).mockResolvedValue(PATH);
    await startSessionLogging("s1");

    expect(toast.success).toHaveBeenCalledWith(
      `Logging this session to ${NAME}`,
      expect.anything()
    );
    expect(successOpts().description).toBe(PATH);
    successOpts().action?.onClick();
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
    expect(openEditorFile).toHaveBeenCalledWith(PATH, false);
    // Show in folder leads somewhere: the link, never the decline slot (#9110).
    expect(successOpts().cancel).toBeUndefined();
    successOpts().link?.onClick();
    expect(showFileInFolder).toHaveBeenCalledWith(PATH, "web-20261225-120000.log");
    expect(useSessionLoggingStore.getState().sessions.has("s1")).toBe(false);
    expect(useSessionLoggingStore.getState().info.has("s1")).toBe(false);
  });

  it("says nothing on stop when the session was not logging after all", async () => {
    vi.mocked(sessionLoggingStop).mockResolvedValue(null);
    await stopSessionLogging("s1");
    expect(toast.success).not.toHaveBeenCalled();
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
