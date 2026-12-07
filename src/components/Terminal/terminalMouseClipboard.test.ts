import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  attachTerminalMouseClipboard,
  copyOnSelectEnabled,
  middleClickPasteEnabled,
  PRIMARY_PASTE_WAIT_MS,
  type MouseClipboardSettings,
  type TerminalMouseClipboardDeps,
} from "./terminalMouseClipboard";
import type { Platform } from "@/utils/platform";

describe("platform defaults (#6755)", () => {
  it("are on for Linux and off on macOS and Windows", () => {
    expect(copyOnSelectEnabled({}, "linux")).toBe(true);
    expect(copyOnSelectEnabled({}, "macos")).toBe(false);
    expect(copyOnSelectEnabled({}, "windows")).toBe(false);
    expect(middleClickPasteEnabled({}, "linux")).toBe(true);
    expect(middleClickPasteEnabled({}, "macos")).toBe(false);
    expect(middleClickPasteEnabled({}, "windows")).toBe(false);
  });

  it("follow an explicit setting on every platform", () => {
    expect(copyOnSelectEnabled({ copyOnSelect: true }, "macos")).toBe(true);
    expect(copyOnSelectEnabled({ copyOnSelect: false }, "linux")).toBe(false);
    expect(middleClickPasteEnabled({ middleClickPaste: true }, "windows")).toBe(true);
    expect(middleClickPasteEnabled({ middleClickPaste: false }, "linux")).toBe(false);
  });
});

describe("attachTerminalMouseClipboard (#6755)", () => {
  let element: HTMLDivElement;
  let inner: HTMLDivElement;
  let settings: MouseClipboardSettings;
  let reporting: boolean;
  let selection: string | undefined;
  let deps: TerminalMouseClipboardDeps;
  let copySelection: Mock<(text: string) => void>;
  let paste: Mock<(text?: string) => void>;

  const setup = (platform: Platform) => {
    deps = {
      platform,
      getSettings: () => settings,
      isMouseReportingActive: () => reporting,
      getSelection: () => selection,
      copySelection,
      paste,
    };
    return attachTerminalMouseClipboard(element, deps);
  };

  const mouse = (type: "mousedown" | "mouseup", button: number) => {
    const e = new MouseEvent(type, { button, bubbles: true, cancelable: true });
    inner.dispatchEvent(e);
    return e;
  };

  const nativePaste = (text: string) => {
    const data = { getData: (t: string) => (t === "text/plain" ? text : "") };
    const e = new Event("paste", { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(e, "clipboardData", { value: data });
    return e;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    element = document.createElement("div");
    inner = document.createElement("div");
    element.appendChild(inner);
    document.body.appendChild(element);
    settings = {};
    reporting = false;
    selection = undefined;
    copySelection = vi.fn();
    paste = vi.fn();
  });

  afterEach(() => {
    element.remove();
    vi.useRealTimers();
  });

  describe("copy on select", () => {
    it("copies the selection on left mouse-up when on", () => {
      setup("macos");
      settings = { copyOnSelect: true };
      selection = "hello";
      mouse("mouseup", 0);
      expect(copySelection).toHaveBeenCalledWith("hello");
    });

    it("does nothing when the setting is off", () => {
      setup("linux");
      settings = { copyOnSelect: false };
      selection = "hello";
      mouse("mouseup", 0);
      expect(copySelection).not.toHaveBeenCalled();
    });

    it("uses the platform default when unset", () => {
      setup("macos");
      selection = "hello";
      mouse("mouseup", 0);
      expect(copySelection).not.toHaveBeenCalled();
    });

    it("does nothing without a selection or for other buttons", () => {
      setup("linux");
      mouse("mouseup", 0);
      selection = "x";
      mouse("mouseup", 2);
      expect(copySelection).not.toHaveBeenCalled();
    });
  });

  describe("middle-click paste off Linux", () => {
    it("pastes the clipboard and stops autoscroll when on", () => {
      setup("windows");
      settings = { middleClickPaste: true };
      const e = mouse("mousedown", 1);
      expect(e.defaultPrevented).toBe(true);
      expect(paste).toHaveBeenCalledWith();
    });

    it("is off by default", () => {
      setup("macos");
      const e = mouse("mousedown", 1);
      expect(e.defaultPrevented).toBe(false);
      expect(paste).not.toHaveBeenCalled();
    });

    it("yields to a program with mouse reporting on", () => {
      setup("windows");
      settings = { middleClickPaste: true };
      reporting = true;
      const e = mouse("mousedown", 1);
      expect(e.defaultPrevented).toBe(false);
      expect(paste).not.toHaveBeenCalled();
    });
  });

  describe("middle-click paste on Linux", () => {
    it("pastes the primary selection from the native paste", () => {
      const handle = setup("linux");
      mouse("mousedown", 1);
      expect(paste).not.toHaveBeenCalled();
      expect(handle.takeNativePaste(nativePaste("primary text"))).toBe(true);
      mouse("mouseup", 1);
      vi.advanceTimersByTime(PRIMARY_PASTE_WAIT_MS * 2);
      expect(paste).toHaveBeenCalledTimes(1);
      expect(paste).toHaveBeenCalledWith("primary text");
    });

    it("takes a native paste that arrives after mouse-up", () => {
      const handle = setup("linux");
      mouse("mousedown", 1);
      mouse("mouseup", 1);
      expect(handle.takeNativePaste(nativePaste("late"))).toBe(true);
      vi.advanceTimersByTime(PRIMARY_PASTE_WAIT_MS * 2);
      expect(paste).toHaveBeenCalledTimes(1);
      expect(paste).toHaveBeenCalledWith("late");
    });

    it("falls back to the clipboard when no primary selection arrives", () => {
      setup("linux");
      mouse("mousedown", 1);
      mouse("mouseup", 1);
      vi.advanceTimersByTime(PRIMARY_PASTE_WAIT_MS - 1);
      expect(paste).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(paste).toHaveBeenCalledTimes(1);
      expect(paste).toHaveBeenCalledWith();
    });

    it("falls back to the clipboard when the primary selection is empty", () => {
      const handle = setup("linux");
      mouse("mousedown", 1);
      handle.takeNativePaste(nativePaste(""));
      expect(paste).toHaveBeenCalledWith(undefined);
    });

    it("leaves a native paste alone when no middle-click is pending", () => {
      const handle = setup("linux");
      expect(handle.takeNativePaste(nativePaste("x"))).toBe(false);
      expect(paste).not.toHaveBeenCalled();
    });

    it("ignores the middle-click when the app owns the mouse", () => {
      const handle = setup("linux");
      reporting = true;
      mouse("mousedown", 1);
      expect(handle.takeNativePaste(nativePaste("primary"))).toBe(false);
      mouse("mouseup", 1);
      vi.advanceTimersByTime(PRIMARY_PASTE_WAIT_MS * 2);
      expect(paste).not.toHaveBeenCalled();
    });

    it("does nothing when switched off", () => {
      const handle = setup("linux");
      settings = { middleClickPaste: false };
      mouse("mousedown", 1);
      expect(handle.takeNativePaste(nativePaste("primary"))).toBe(false);
      mouse("mouseup", 1);
      vi.advanceTimersByTime(PRIMARY_PASTE_WAIT_MS * 2);
      expect(paste).not.toHaveBeenCalled();
    });

    it("cancels a pending fallback on dispose", () => {
      const handle = setup("linux");
      mouse("mousedown", 1);
      mouse("mouseup", 1);
      handle.dispose();
      vi.advanceTimersByTime(PRIMARY_PASTE_WAIT_MS * 2);
      mouse("mousedown", 1);
      expect(paste).not.toHaveBeenCalled();
    });
  });
});
