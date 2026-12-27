/**
 * Background failures ask the OS for attention from one place (#9494): when
 * the notification history records a failure or warning as missed, it calls
 * the shared, rate-limited window-attention helper, the same one the terminal
 * bell uses. Success and info never ask.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock sonner so tests exercise the wrapper's behavior, not real DOM toasts.
const sonner = vi.hoisted(() => ({
  success: vi.fn((_m: unknown, _o?: unknown) => "s"),
  info: vi.fn((_m: unknown, _o?: unknown) => "i"),
  error: vi.fn((_m: unknown, _o?: unknown) => "e"),
  warning: vi.fn((_m: unknown, _o?: unknown) => "w"),
  loading: vi.fn((_m: unknown, _o?: unknown) => "sonner-loading"),
  dismiss: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: sonner }));
vi.mock("@/utils/frontendLog", () => ({
  frontendError: vi.fn(),
  fireAndForget: vi.fn(),
}));

import { createBellFlash, ringTerminalBell } from "@/components/Terminal/terminalBell";
import { installClock } from "@/utils/clock";
import { setAttentionWindowForTest, WINDOW_ATTENTION_INTERVAL_MS } from "@/utils/windowAttention";
import { toast } from "./toast";
import {
  closeNotificationHistory,
  getToastHistory,
  openNotificationHistory,
  resetToastHistory,
} from "./toastHistory";

describe("background failures ask for attention (#9494)", () => {
  let now = 0;
  let restoreClock: () => void;
  let focused = false;
  let request: ReturnType<typeof vi.fn<() => Promise<void>>>;

  beforeEach(() => {
    vi.clearAllMocks();
    toast.dismiss();
    resetToastHistory();
    now = 1_000_000;
    restoreClock = installClock({ monotonic: () => now });
    focused = false;
    request = vi.fn<() => Promise<void>>(() => Promise.resolve());
    setAttentionWindowForTest({ isFocused: () => focused, request });
  });

  afterEach(() => {
    closeNotificationHistory();
    setAttentionWindowForTest(null);
    restoreClock();
  });

  it("asks once when an error is raised while the window is in the background", () => {
    toast.error("Couldn't reconnect to “Build Box”");
    expect(getToastHistory().entries[0].missed).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("asks for a background failure toast and a warning", () => {
    toast.failure({ title: "Automation “Deploy” failed", reason: "exit 1" });
    expect(request).toHaveBeenCalledTimes(1);
    now += WINDOW_ATTENTION_INTERVAL_MS;
    toast.warning("“web” is down");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("asks nothing for a failure raised while the window is focused", () => {
    focused = true;
    toast.error("Couldn't connect");
    expect(request).not.toHaveBeenCalled();
  });

  it("never asks for success or info, even in the background", () => {
    // toast-policy: background — test of the background rule
    toast.success("Ran “Deploy” in Bash 2");
    // toast-policy: background — test of the background rule
    toast.info("Reconnected to “Build Box”");
    expect(getToastHistory().missed).toBe(2);
    expect(request).not.toHaveBeenCalled();
  });

  it("asks nothing while the notification panel is open", () => {
    openNotificationHistory();
    toast.error("Couldn't connect");
    expect(request).not.toHaveBeenCalled();
  });

  it("rate-limits a burst of background failures to one request per interval", () => {
    toast.error("Monitor “a” is down");
    toast.error("Monitor “b” is down");
    toast.warning("Host “c” is low on disk");
    expect(request).toHaveBeenCalledTimes(1);
    now += WINDOW_ATTENTION_INTERVAL_MS - 1;
    toast.error("Monitor “d” is down");
    expect(request).toHaveBeenCalledTimes(1);
    now += 1;
    toast.error("Monitor “e” is down");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("shares one rate limit with the terminal bell", () => {
    const flash = createBellFlash(document.createElement("div"));
    ringTerminalBell({ onScreen: false, mode: "visual", flash });
    expect(request).toHaveBeenCalledTimes(1);
    toast.error("Couldn't reconnect to “Build Box”");
    expect(request).toHaveBeenCalledTimes(1);
  });
});
