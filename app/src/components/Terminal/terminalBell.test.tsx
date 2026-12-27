/**
 * The bell of the terminal the user is looking at (#8495): a shown terminal
 * flashes once per bell with a rate limit, an unfocused window asks the OS for
 * attention with its own rate limit, and the "Off" setting does neither.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { installClock } from "@/utils/clock";
import {
  BELL_ATTENTION_INTERVAL_MS,
  BELL_FLASH_CLASS,
  BELL_FLASH_INTERVAL_MS,
  BELL_FLASH_MS,
  createBellFlash,
  requestBellAttention,
  resetTerminalBellForTest,
  resolveTerminalBell,
  ringTerminalBell,
  type AttentionWindow,
} from "./terminalBell";
import { TerminalBellChip } from "./TerminalBellChip";

function fakeWindow(focused: boolean) {
  const request = vi.fn(() => Promise.resolve());
  const win: AttentionWindow = { isFocused: () => focused, request };
  return { win, request };
}

describe("terminal bell (#8495)", () => {
  let now = 0;
  let restoreClock: () => void;
  let el: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    now = 1_000_000;
    restoreClock = installClock({ monotonic: () => now });
    resetTerminalBellForTest();
    el = document.createElement("div");
  });

  afterEach(() => {
    restoreClock();
    vi.useRealTimers();
  });

  describe("resolveTerminalBell", () => {
    it("defaults to visual and keeps an explicit off", () => {
      expect(resolveTerminalBell({})).toBe("visual");
      expect(resolveTerminalBell({ terminalBell: "visual" })).toBe("visual");
      expect(resolveTerminalBell({ terminalBell: "off" })).toBe("off");
    });
  });

  describe("createBellFlash", () => {
    it("flashes for BELL_FLASH_MS and counts the flash", () => {
      const flash = createBellFlash(el);
      flash.flash();
      expect(el.classList.contains(BELL_FLASH_CLASS)).toBe(true);
      expect(el.dataset.bellFlashes).toBe("1");
      vi.advanceTimersByTime(BELL_FLASH_MS);
      expect(el.classList.contains(BELL_FLASH_CLASS)).toBe(false);
    });

    it("flashes repeated bells at most once per interval", () => {
      const flash = createBellFlash(el);
      flash.flash();
      now += BELL_FLASH_INTERVAL_MS - 1;
      flash.flash();
      expect(el.dataset.bellFlashes).toBe("1");
      now += 1;
      flash.flash();
      expect(el.dataset.bellFlashes).toBe("2");
    });

    it("stops a running flash when disposed", () => {
      const flash = createBellFlash(el);
      flash.flash();
      flash.dispose();
      expect(el.classList.contains(BELL_FLASH_CLASS)).toBe(false);
    });
  });

  describe("requestBellAttention", () => {
    it("asks nothing while the window is focused", () => {
      const { win, request } = fakeWindow(true);
      requestBellAttention(win);
      expect(request).not.toHaveBeenCalled();
    });

    it("asks once per interval while the window is not focused", () => {
      const { win, request } = fakeWindow(false);
      requestBellAttention(win);
      requestBellAttention(win);
      expect(request).toHaveBeenCalledTimes(1);
      now += BELL_ATTENTION_INTERVAL_MS;
      requestBellAttention(win);
      expect(request).toHaveBeenCalledTimes(2);
    });

    it("asks the Tauri window informationally by default", () => {
      const requestUserAttention = vi.fn(() => Promise.resolve());
      vi.mocked(getCurrentWindow).mockReturnValueOnce({
        requestUserAttention,
      } as unknown as ReturnType<typeof getCurrentWindow>);
      const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
      requestBellAttention();
      expect(requestUserAttention).toHaveBeenCalledWith(2);
      hasFocus.mockRestore();
    });
  });

  describe("ringTerminalBell", () => {
    it("flashes the shown terminal and marks an unfocused window", () => {
      const { win, request } = fakeWindow(false);
      ringTerminalBell({ onScreen: true, mode: "visual", flash: createBellFlash(el), window: win });
      expect(el.classList.contains(BELL_FLASH_CLASS)).toBe(true);
      expect(request).toHaveBeenCalledTimes(1);
    });

    it("does not flash a terminal that is not shown, but still marks the window", () => {
      const { win, request } = fakeWindow(false);
      ringTerminalBell({
        onScreen: false,
        mode: "visual",
        flash: createBellFlash(el),
        window: win,
      });
      expect(el.classList.contains(BELL_FLASH_CLASS)).toBe(false);
      expect(request).toHaveBeenCalledTimes(1);
    });

    it("does nothing when the bell is off", () => {
      const { win, request } = fakeWindow(false);
      ringTerminalBell({ onScreen: true, mode: "off", flash: createBellFlash(el), window: win });
      expect(el.classList.contains(BELL_FLASH_CLASS)).toBe(false);
      expect(request).not.toHaveBeenCalled();
    });

    it("announces the shown terminal's bell, never a hidden one's or an off bell (#9458)", () => {
      const { win } = fakeWindow(true);
      const announce = vi.fn();
      ringTerminalBell({
        onScreen: true,
        mode: "visual",
        flash: createBellFlash(el),
        window: win,
        announce,
      });
      expect(announce).toHaveBeenCalledTimes(1);
      ringTerminalBell({
        onScreen: false,
        mode: "visual",
        flash: createBellFlash(el),
        window: win,
        announce,
      });
      ringTerminalBell({
        onScreen: true,
        mode: "off",
        flash: createBellFlash(el),
        window: win,
        announce,
      });
      expect(announce).toHaveBeenCalledTimes(1);
    });
  });

  describe("the corner bell chip (#9458)", () => {
    let container: HTMLDivElement;
    let root: Root;
    const chips = () => container.querySelectorAll<HTMLElement>("[data-testid=terminal-bell-chip]");

    beforeEach(() => {
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
    });

    afterEach(() => {
      act(() => root.unmount());
      container.remove();
    });

    it("shows for the flash of its own tab only, and goes with it", () => {
      const flash = createBellFlash(el, "t1");
      act(() =>
        root.render(
          <>
            <TerminalBellChip tabId="t1" />
            <TerminalBellChip tabId="t2" />
          </>
        )
      );
      expect(chips()).toHaveLength(0);

      act(() => flash.flash());
      expect(chips()).toHaveLength(1);
      const chip = chips()[0];
      expect(chip.className).toBe("terminal-bell-chip");
      expect(chip.textContent).toBe("Bell");
      // The announcer speaks the bell; the chip is not read twice.
      expect(chip.getAttribute("aria-hidden")).toBe("true");

      act(() => {
        vi.advanceTimersByTime(BELL_FLASH_MS);
      });
      expect(chips()).toHaveLength(0);
    });

    it("goes when the flash is disposed", () => {
      const flash = createBellFlash(el, "t1");
      act(() => root.render(<TerminalBellChip tabId="t1" />));
      act(() => flash.flash());
      expect(chips()).toHaveLength(1);
      act(() => flash.dispose());
      expect(chips()).toHaveLength(0);
    });
  });
});
