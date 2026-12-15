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
    expect(indicator()?.textContent).toBe("Text 15 px");
    act(() => vi.advanceTimersByTime(TERMINAL_TEXT_SIZE_INDICATOR_MS));
    expect(indicator()).toBeNull();
  });

  it("shows the setting's size on a reset", () => {
    render("tab-a");
    act(() => stepTerminalTextSize("tab-a", 3));
    act(() => resetTerminalTextSize("tab-a"));
    expect(indicator()?.textContent).toBe("Text 14 px");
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
});
