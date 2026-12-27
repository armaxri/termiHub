/**
 * The terminal text size level shows briefly in the terminal corner on every
 * Cmd/Ctrl + = / - / 0 press (#6754), and only in the terminal it changed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { resetTerminalTextSize, stepTerminalTextSize } from "@/services/terminalTextSize";
import { clearOverrides, getActionAccelerator, setOverride } from "@/services/keybindings";
import { attachTerminalWheelZoom } from "./terminalWheelZoom";
import {
  TERMINAL_TEXT_SIZE_INDICATOR_MS,
  TerminalTextSizeIndicator,
} from "./TerminalTextSizeIndicator";

setupSettingsRegion();

let container: HTMLDivElement;
let root: Root;

function render(tabId: string): void {
  act(() => root.render(<TerminalTextSizeIndicator tabId={tabId} />));
}

const indicator = () => container.querySelector('[data-testid="terminal-text-size-indicator"]');

beforeEach(() => {
  vi.useFakeTimers();
  useAppStore.setState({ ...useAppStore.getInitialState() });
  seedSettings({ fontSize: 14 });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("TerminalTextSizeIndicator", () => {
  it("shows nothing until the size is changed", () => {
    render("tab-a");
    expect(indicator()).toBeNull();
  });

  it("shows the new size on a press, then hides again", () => {
    render("tab-a");
    act(() => stepTerminalTextSize("tab-a", 1));
    expect(indicator()?.textContent).toMatch(/^Text 15 px · /);
    act(() => vi.advanceTimersByTime(TERMINAL_TEXT_SIZE_INDICATOR_MS));
    expect(indicator()).toBeNull();
  });

  it("shows the setting's size on a reset", () => {
    render("tab-a");
    act(() => stepTerminalTextSize("tab-a", 3));
    act(() => resetTerminalTextSize("tab-a"));
    expect(indicator()?.textContent).toBe("Text 14 px");
  });

  it("names the platform's reset shortcut while the size differs from the setting (#8498)", () => {
    render("tab-a");
    act(() => stepTerminalTextSize("tab-a", 1));
    const accelerator = getActionAccelerator("reset-terminal-text");
    expect(accelerator).toMatch(/^(Cmd|Ctrl)\+0$/);
    expect(indicator()?.textContent).toBe(`Text 15 px · ${accelerator} resets`);
  });

  it("follows a rebound reset shortcut (#8498)", () => {
    setOverride("reset-terminal-text", { key: "r", ctrl: true, alt: true });
    try {
      render("tab-a");
      act(() => stepTerminalTextSize("tab-a", -1));
      expect(indicator()?.textContent).toBe(
        `Text 13 px · ${getActionAccelerator("reset-terminal-text")} resets`
      );
      expect(getActionAccelerator("reset-terminal-text")).toContain("R");
    } finally {
      clearOverrides();
    }
  });

  it("drops the reset hint once back at the setting's size (#8498)", () => {
    render("tab-a");
    act(() => stepTerminalTextSize("tab-a", 1));
    act(() => stepTerminalTextSize("tab-a", -1));
    expect(indicator()?.textContent).toBe("Text 14 px");
    expect(container.querySelector('[data-testid="terminal-text-size-reset-hint"]')).toBeNull();
  });

  it("is announced politely to screen readers", () => {
    render("tab-a");
    act(() => stepTerminalTextSize("tab-a", 1));
    expect(indicator()?.getAttribute("role")).toBe("status");
  });

  it("ignores a press in another terminal", () => {
    render("tab-a");
    act(() => stepTerminalTextSize("tab-b", 1));
    expect(indicator()).toBeNull();
  });

  describe("at a limit of the 8-32 px range (#9460)", () => {
    const limitHint = () =>
      container.querySelector('[data-testid="terminal-text-size-limit-hint"]')?.textContent;

    it("says largest when a Bigger press at 32 px changes nothing", () => {
      render("tab-a");
      act(() => stepTerminalTextSize("tab-a", 18));
      act(() => stepTerminalTextSize("tab-a", 1));
      const reset = getActionAccelerator("reset-terminal-text");
      expect(indicator()?.textContent).toBe(`Text 32 px · largest · ${reset} resets`);
      expect(limitHint()).toBe(" · largest");
    });

    it("says smallest when a Smaller press at 8 px changes nothing", () => {
      render("tab-a");
      act(() => stepTerminalTextSize("tab-a", -6));
      act(() => stepTerminalTextSize("tab-a", -1));
      expect(indicator()?.textContent).toMatch(/^Text 8 px · smallest · /);
    });

    it("says nothing about a limit inside the range", () => {
      render("tab-a");
      act(() => stepTerminalTextSize("tab-a", 17));
      expect(indicator()?.textContent).toMatch(/^Text 31 px · /);
      expect(limitHint()).toBeUndefined();
    });

    it("says largest for a Ctrl+wheel step at 32 px", () => {
      render("tab-a");
      act(() => stepTerminalTextSize("tab-a", 18));
      const el = document.createElement("div");
      container.appendChild(el);
      const zoom = attachTerminalWheelZoom(el, {
        platform: "linux",
        isMouseReportingActive: () => false,
        step: (delta) => stepTerminalTextSize("tab-a", delta),
      });
      act(() => vi.advanceTimersByTime(TERMINAL_TEXT_SIZE_INDICATOR_MS));
      expect(indicator()).toBeNull();
      act(() => {
        el.dispatchEvent(
          new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -100 })
        );
      });
      zoom.dispose();
      expect(limitHint()).toBe(" · largest");
      expect(useAppStore.getState().tabTextSize["tab-a"]).toBe(32);
    });
  });
});
