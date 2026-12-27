/** The one OS attention request every reason shares (#9494). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { installClock } from "@/utils/clock";
import {
  requestWindowAttention,
  setAttentionWindowForTest,
  WINDOW_ATTENTION_INTERVAL_MS,
  type AttentionWindow,
} from "./windowAttention";

function fakeWindow(focused: boolean) {
  const request = vi.fn(() => Promise.resolve());
  const win: AttentionWindow = { isFocused: () => focused, request };
  return { win, request };
}

describe("requestWindowAttention", () => {
  let now = 0;
  let restoreClock: () => void;

  beforeEach(() => {
    now = 1_000_000;
    restoreClock = installClock({ monotonic: () => now });
    setAttentionWindowForTest(null);
  });

  afterEach(() => {
    setAttentionWindowForTest(null);
    restoreClock();
  });

  it("asks nothing while the window is focused", () => {
    const { win, request } = fakeWindow(true);
    requestWindowAttention(win);
    expect(request).not.toHaveBeenCalled();
  });

  it("asks once per interval while the window is not focused", () => {
    const { win, request } = fakeWindow(false);
    requestWindowAttention(win);
    requestWindowAttention(win);
    expect(request).toHaveBeenCalledTimes(1);
    now += WINDOW_ATTENTION_INTERVAL_MS;
    requestWindowAttention(win);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("reads the window seam a test installs", () => {
    const { win, request } = fakeWindow(false);
    setAttentionWindowForTest(win);
    requestWindowAttention();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("asks the Tauri window informationally by default", () => {
    const requestUserAttention = vi.fn(() => Promise.resolve());
    vi.mocked(getCurrentWindow).mockReturnValueOnce({
      requestUserAttention,
    } as unknown as ReturnType<typeof getCurrentWindow>);
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    requestWindowAttention();
    expect(requestUserAttention).toHaveBeenCalledWith(2);
    hasFocus.mockRestore();
  });
});
