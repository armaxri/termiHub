/**
 * The one-time "Ctrl+F6 leaves the terminal" chip (#8497) shows only on the
 * terminal it was offered on, stays out of the accessibility tree (the input's
 * description says it) and goes away on its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { clearOverrides } from "@/services/keybindings";
import { TerminalLeaveHint } from "./TerminalLeaveHint";
import {
  __resetTerminalLeaveHintForTest,
  currentTerminalLeaveHint,
  offerTerminalLeaveHint,
  TERMINAL_LEAVE_HINT_MS,
  terminalLeaveHintText,
  terminalLeaveKeys,
} from "./terminalLeaveKeys";

let container: HTMLDivElement;
let root: Root;

const chip = () => container.querySelector('[data-testid="terminal-leave-hint"]');

beforeEach(() => {
  vi.useFakeTimers();
  clearOverrides();
  __resetTerminalLeaveHintForTest();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("TerminalLeaveHint", () => {
  it("renders nothing until the chip is offered", () => {
    act(() => root.render(<TerminalLeaveHint tabId="t1" />));
    expect(chip()).toBeNull();
  });

  it("shows the leave key on the offered terminal only, hidden from screen readers", () => {
    act(() =>
      root.render(
        <>
          <TerminalLeaveHint tabId="t1" />
          <TerminalLeaveHint tabId="t2" />
        </>
      )
    );
    act(() => offerTerminalLeaveHint("t1"));
    const shown = container.querySelectorAll('[data-testid="terminal-leave-hint"]');
    expect(shown).toHaveLength(1);
    expect(shown[0].textContent).toBe(terminalLeaveHintText());
    expect(shown[0].getAttribute("aria-hidden")).toBe("true");
    // The key is the shared key cap (#9413); the rest of the line is text.
    const cap = shown[0].querySelector("kbd.ui-keycap");
    expect(cap?.textContent).toBe(terminalLeaveKeys().next);
  });

  it("goes away on its own and does not come back", () => {
    act(() => root.render(<TerminalLeaveHint tabId="t1" />));
    act(() => offerTerminalLeaveHint("t1"));
    act(() => vi.advanceTimersByTime(TERMINAL_LEAVE_HINT_MS - 1));
    expect(chip()).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(chip()).toBeNull();
    act(() => offerTerminalLeaveHint("t1"));
    expect(chip()).toBeNull();
    expect(currentTerminalLeaveHint()).toBeNull();
  });
});
