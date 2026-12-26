/** The dispatcher's `pointTerminal` routing (#8871, #8940). */
import { describe, expect, it, vi } from "vitest";
import { dispatchCommand, type BridgeDeps } from "./dispatcher";

function deps(overrides: Partial<BridgeDeps> = {}): BridgeDeps {
  return {
    root: document,
    readTerminal: () => undefined,
    scrollTerminal: () => false,
    getTerminalViewport: () => undefined,
    getActiveTabId: () => "tab-1",
    getState: () => ({}),
    sendTerminalInput: async () => false,
    resizeWindow: async () => {},
    screenshot: async () => "data:image/png;base64,AAAA",
    emitEvent: async () => {},
    ...overrides,
  };
}

describe("pointTerminal", () => {
  it("passes the command to the active tab's terminal and returns its result", async () => {
    const pointTerminal = vi.fn(() => ({ title: "/a · Ctrl+click to open" }));
    const command = { action: "pointTerminal", y: 3, col: 4, gesture: "hover" } as const;
    const res = await dispatchCommand(command, deps({ pointTerminal }));
    expect(pointTerminal).toHaveBeenCalledWith("tab-1", command);
    expect(res).toEqual({
      ok: true,
      action: "pointTerminal",
      value: { title: "/a · Ctrl+click to open" },
    });
  });

  it("fails with the reason the terminal gave", async () => {
    const res = await dispatchCommand(
      { action: "pointTerminal", tabId: "t", y: 99, col: 0, gesture: "click" },
      deps({ pointTerminal: () => ({ error: "row 99 is outside the viewport (0..23)" }) })
    );
    expect(res).toMatchObject({ ok: false, error: "row 99 is outside the viewport (0..23)" });
  });

  it("fails when no terminal is registered or the verb is unavailable", async () => {
    const command = { action: "pointTerminal", y: 0, col: 0, gesture: "hover" } as const;
    expect(await dispatchCommand(command, deps({ pointTerminal: () => undefined }))).toMatchObject({
      ok: false,
      error: 'no terminal registered for tab "tab-1"',
    });
    expect(await dispatchCommand(command, deps())).toMatchObject({
      ok: false,
      error: "terminal pointing is not available",
    });
  });
});
