/**
 * The `pointTerminal` bridge verb (#8871, #8940) against the real xterm: the
 * mouse events land on the cell's centre, carry the link-opening key only when
 * asked, and the result reports the terminal's shared hover tip (#9861).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal as XTerm } from "@xterm/xterm";
import { pointTerminal } from "./terminalPointer";
import {
  hideTerminalHoverTip,
  showTerminalHoverTip,
  useTerminalHoverTipStore,
} from "@/services/terminalHoverTip";

vi.mock("@/utils/platform", () => ({ isMac: () => mockMac }));

let mockMac = false;

interface Seen {
  type: string;
  x: number;
  y: number;
  meta: boolean;
  ctrl: boolean;
}

describe("pointTerminal (#8871)", () => {
  let term: XTerm;
  let host: HTMLDivElement;
  let seen: Seen[];

  beforeEach(() => {
    mockMac = false;
    term = new XTerm({ cols: 10, rows: 4, scrollback: 50 });
    host = document.createElement("div");
    document.body.appendChild(host);
    term.open(host);
    const screen = term.element!.querySelector(".xterm-screen")!;
    // jsdom lays nothing out: a 100x40 px screen makes each cell 10x10 px.
    screen.getBoundingClientRect = () =>
      ({ left: 5, top: 7, width: 100, height: 40, right: 105, bottom: 47 }) as DOMRect;
    seen = [];
    for (const type of ["mousemove", "mousedown", "mouseup", "click"]) {
      screen.addEventListener(type, (e) => {
        const m = e as MouseEvent;
        seen.push({ type, x: m.clientX, y: m.clientY, meta: m.metaKey, ctrl: m.ctrlKey });
      });
    }
  });

  afterEach(() => {
    useTerminalHoverTipStore.setState({ tip: null });
    term.dispose();
    host.remove();
  });

  it("hovers the centre of the cell with a plain mousemove", () => {
    const result = pointTerminal(term, { y: 1, col: 2, gesture: "hover" });
    expect(result).toEqual({ title: null });
    expect(seen).toEqual([{ type: "mousemove", x: 30, y: 22, meta: false, ctrl: false }]);
  });

  it("clicks with Ctrl held off macOS when asked for the link key", () => {
    pointTerminal(term, { y: 0, col: 0, gesture: "click", linkModifier: true });
    expect(seen.map((e) => e.type)).toEqual(["mousemove", "mousedown", "mouseup", "click"]);
    expect(seen.every((e) => e.ctrl && !e.meta)).toBe(true);
  });

  it("clicks with Cmd held on macOS when asked for the link key", () => {
    mockMac = true;
    pointTerminal(term, { y: 0, col: 0, gesture: "click", linkModifier: true });
    expect(seen.every((e) => e.meta && !e.ctrl)).toBe(true);
  });

  it("reports the text of the terminal's shared hover tip (#9861)", () => {
    // A hovered link shows its target in the shared tip, never a native title.
    const anchor = { left: 0, top: 0, width: 1, height: 1 };
    showTerminalHoverTip(term, "/tmp/a.txt:3 · Ctrl+click to open in editor", anchor, "link");
    expect(pointTerminal(term, { y: 0, col: 0, gesture: "hover" })).toEqual({
      title: "/tmp/a.txt:3 · Ctrl+click to open in editor",
    });
    hideTerminalHoverTip(term, "link");
    expect(pointTerminal(term, { y: 0, col: 0, gesture: "hover" })).toEqual({ title: null });
  });

  it("ignores another terminal's hover tip", () => {
    const other = {};
    showTerminalHoverTip(other, "/elsewhere · Ctrl+click to open", {
      left: 0,
      top: 0,
      width: 1,
      height: 1,
    });
    expect(pointTerminal(term, { y: 0, col: 0, gesture: "hover" })).toEqual({ title: null });
  });

  it("falls back to the terminal element's native title", () => {
    term.element!.title = "/tmp/a.txt · Ctrl+click to open";
    expect(pointTerminal(term, { y: 0, col: 0, gesture: "hover" })).toEqual({
      title: "/tmp/a.txt · Ctrl+click to open",
    });
  });

  it("refuses a cell outside the viewport", () => {
    expect(pointTerminal(term, { y: 4, col: 0, gesture: "hover" })).toEqual({
      error: "row 4 is outside the viewport (0..3)",
    });
    expect(pointTerminal(term, { y: 0, col: 10, gesture: "hover" })).toEqual({
      error: "column 10 is outside the grid (0..9)",
    });
    expect(seen).toEqual([]);
  });
});
