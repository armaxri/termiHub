/**
 * The one-time "this program uses the mouse" chip (#8831): offered the first
 * time a program in a tab turns mouse reporting on, once per tab, with the
 * platform's selection modifier, and never in the way of xterm's own DECSET.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetTerminalMouseModeHintForTest,
  currentTerminalMouseModeHint,
  enablesMouseReporting,
  terminalMouseModeHintText,
  wireTerminalMouseModeHint,
  type MouseModeHintTerminal,
} from "./terminalMouseMode";

type CsiCallback = (params: (number | number[])[]) => boolean;

/** A terminal whose parser records the DECSET handler wired onto it. */
function fakeTerminal() {
  const handlers: { id: { prefix?: string; final: string }; callback: CsiCallback }[] = [];
  const dispose = vi.fn();
  const terminal: MouseModeHintTerminal = {
    parser: {
      registerCsiHandler: (id, callback) => {
        handlers.push({ id, callback });
        return { dispose };
      },
    },
  };
  /** Feed `CSI ? <params> h` through the handler; returns its result. */
  const decset = (...params: number[]) => {
    const h = handlers.find((x) => x.id.prefix === "?" && x.id.final === "h");
    if (!h) throw new Error("no DECSET handler registered");
    return h.callback(params);
  };
  return { terminal, decset, dispose };
}

beforeEach(() => {
  __resetTerminalMouseModeHintForTest();
});

describe("enablesMouseReporting", () => {
  it.each([[9], [1000], [1002], [1003], [1006, 1000]])("counts mode %s", (...modes) => {
    expect(enablesMouseReporting(modes)).toBe(true);
  });

  it.each([[1006], [1005], [1015], [2004], [25], [1049]])("ignores mode %s", (mode) => {
    expect(enablesMouseReporting([mode])).toBe(false);
  });
});

describe("terminalMouseModeHintText", () => {
  it("names Option+drag on macOS, as the rest of the app names the key (#9144)", () => {
    expect(terminalMouseModeHintText("macos")).toBe(
      "This program uses the mouse. Option+drag selects text, Shift+right-click opens the menu."
    );
  });

  it.each(["windows", "linux"] as const)("names Shift+drag on %s", (platform) => {
    expect(terminalMouseModeHintText(platform)).toBe(
      "This program uses the mouse. Shift+drag selects text, Shift+right-click opens the menu."
    );
  });
});

describe("wireTerminalMouseModeHint", () => {
  it("shows the chip when a program turns mouse reporting on", () => {
    const { terminal, decset } = fakeTerminal();
    wireTerminalMouseModeHint(terminal, "tab-1", "macos");
    expect(currentTerminalMouseModeHint("tab-1")).toBeNull();

    decset(1000, 1006);

    expect(currentTerminalMouseModeHint("tab-1")).toBe(terminalMouseModeHintText("macos"));
  });

  it("leaves xterm's own DECSET handling to run", () => {
    const { terminal, decset } = fakeTerminal();
    wireTerminalMouseModeHint(terminal, "tab-1", "linux");
    expect(decset(1002)).toBe(false);
    expect(decset(2004)).toBe(false);
  });

  it("does not show for modes that are not mouse reporting", () => {
    const { terminal, decset } = fakeTerminal();
    wireTerminalMouseModeHint(terminal, "tab-1", "linux");
    decset(2004);
    decset(1049);
    decset(1006);
    expect(currentTerminalMouseModeHint("tab-1")).toBeNull();
  });

  it("shows once per tab, even across a remount", () => {
    const first = fakeTerminal();
    const stop = wireTerminalMouseModeHint(first.terminal, "tab-1", "linux");
    first.decset(1000);
    stop();
    expect(first.dispose).toHaveBeenCalled();
    expect(currentTerminalMouseModeHint("tab-1")).toBeNull();

    const again = fakeTerminal();
    wireTerminalMouseModeHint(again.terminal, "tab-1", "linux");
    again.decset(1000);
    again.decset(1003);
    expect(currentTerminalMouseModeHint("tab-1")).toBeNull();
  });

  it("shows separately on another tab", () => {
    const a = fakeTerminal();
    const b = fakeTerminal();
    wireTerminalMouseModeHint(a.terminal, "tab-1", "linux");
    wireTerminalMouseModeHint(b.terminal, "tab-2", "linux");
    a.decset(1000);
    b.decset(1000);
    expect(currentTerminalMouseModeHint("tab-1")).not.toBeNull();
    expect(currentTerminalMouseModeHint("tab-2")).not.toBeNull();
  });
});
