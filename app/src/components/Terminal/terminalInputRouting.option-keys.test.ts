/**
 * Option combos still reach the terminal on macOS (#8831).
 *
 * `macOptionClickForcesSelection` only changes Option+click. Option+key must
 * keep reaching the PTY, since German and Swiss Mac layouts type "@", "|" and
 * "~" with Option. Runs against the real keybinding service.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearOverrides } from "@/services/keybindings";
import { routeTerminalKeyEvent, type TerminalKeyRoutingContext } from "./terminalInputRouting";

const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15";

function context(): TerminalKeyRoutingContext {
  return {
    hasSession: true,
    isViewMode: false,
    passthroughEnabled: true,
    hasCommandMarks: () => false,
    copySelection: vi.fn(),
    paste: vi.fn(),
    selectAll: vi.fn(),
  };
}

beforeEach(() => {
  clearOverrides();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC_UA);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("routeTerminalKeyEvent — Option characters on a German Mac (#8831)", () => {
  it.each([
    ["@ (Option+L)", { key: "@", code: "KeyL", altKey: true }],
    ["| (Option+7)", { key: "|", code: "Digit7", altKey: true }],
    ["~ (Option+N)", { key: "~", code: "KeyN", altKey: true }],
    ["[ (Option+5)", { key: "[", code: "Digit5", altKey: true }],
  ])("lets %s reach the PTY", (_name, init) => {
    const event = new KeyboardEvent("keydown", { cancelable: true, ...init });
    expect(routeTerminalKeyEvent(event, context())).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  });
});
