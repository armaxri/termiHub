import { describe, it, expect, vi, beforeEach } from "vitest";
import type { TerminalInputRefusedEvent } from "@/types/generated/TerminalInputRefusedEvent";

const toastFailure = vi.fn();
vi.mock("@/components/ui", () => ({
  toast: { failure: (...args: unknown[]) => toastFailure(...args) },
}));
vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
  frontendError: vi.fn(),
}));

const shown = new Set<string>();
let listener: ((event: TerminalInputRefusedEvent) => void) | null = null;
const onTerminalInputRefused = vi.fn(
  async (callback: (event: TerminalInputRefusedEvent) => void) => {
    listener = callback;
    return () => {};
  }
);
vi.mock("@/services/events", () => ({
  onTerminalInputRefused: (callback: (event: TerminalInputRefusedEvent) => void) =>
    onTerminalInputRefused(callback),
  terminalDispatcher: { showsSession: (id: string) => shown.has(id) },
}));

import {
  ensureInputRefusedSubscribed,
  handleTerminalInputRefused,
  resetInputRefusedSubscriptionForTest,
  showInputNotSent,
} from "./inputNotSentNotice";
import { frontendError } from "@/utils/frontendLog";

const REASON = "Session is not taking input: the write is still pending after 10 s";

describe("input an agent refused (#7345)", () => {
  beforeEach(() => {
    toastFailure.mockReset();
    onTerminalInputRefused.mockClear();
    vi.mocked(frontendError).mockReset();
    shown.clear();
    listener = null;
    resetInputRefusedSubscriptionForTest();
  });

  it("shows one replaceable toast per session with the agent's reason", () => {
    shown.add("s1");
    handleTerminalInputRefused({ sessionId: "s1", reason: REASON });
    handleTerminalInputRefused({ sessionId: "s1", reason: REASON });

    expect(toastFailure).toHaveBeenCalledTimes(2);
    for (const call of toastFailure.mock.calls) {
      // The same id: the second replaces the first instead of stacking.
      expect(call[0]).toEqual({
        title: "Input wasn't sent",
        reason: REASON,
        id: "input-not-sent-s1",
      });
    }
    expect(frontendError).toHaveBeenCalledWith("terminal", expect.stringContaining(REASON));
  });

  it("uses the same toast as a direct session's timed-out input (#7317)", () => {
    showInputNotSent("s1", "input not sent after 30 s: input queue full");
    expect(toastFailure).toHaveBeenCalledWith({
      title: "Input wasn't sent",
      reason: "input not sent after 30 s: input queue full",
      id: "input-not-sent-s1",
    });
  });

  it("stays quiet in a window that does not show the session", () => {
    shown.add("other");
    handleTerminalInputRefused({ sessionId: "s1", reason: REASON });
    expect(toastFailure).not.toHaveBeenCalled();
    expect(frontendError).not.toHaveBeenCalled();
  });

  it("subscribes to the backend event once and shows what arrives", async () => {
    shown.add("s1");
    await ensureInputRefusedSubscribed();
    await ensureInputRefusedSubscribed();
    expect(onTerminalInputRefused).toHaveBeenCalledTimes(1);

    listener?.({ sessionId: "s1", reason: REASON });
    expect(toastFailure).toHaveBeenCalledTimes(1);
  });

  it("retries the subscription after a failed attempt", async () => {
    onTerminalInputRefused.mockRejectedValueOnce(new Error("no ipc"));
    await ensureInputRefusedSubscribed();
    await ensureInputRefusedSubscribed();
    expect(onTerminalInputRefused).toHaveBeenCalledTimes(2);
  });
});
