/**
 * Tests for the scroll area re-align after a row height change (#8515).
 *
 * The end-to-end check (real layout, real wheel) is the visual spec
 * tests/visual/scrollAfterTextSize.spec.ts; these pin the adapter's behaviour
 * and fail loudly if an xterm upgrade removes the private viewport it uses.
 */
import { describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";

import { keepScrollAreaAligned, realignScrollArea } from "./scrollAreaAlign";

type Listener = () => void;

/** An xterm-shaped stub with a private viewport and a settable row height. */
function stubTerminal(height: number) {
  const viewport = { _latestYDisp: 40 as number | undefined, _sync: vi.fn() };
  const listeners: { resize: Listener[]; render: Listener[] } = { resize: [], render: [] };
  const subscribe = (list: Listener[]) => (cb: Listener) => {
    list.push(cb);
    return { dispose: () => list.splice(list.indexOf(cb), 1) };
  };
  const core = {
    _viewport: viewport,
    _renderService: { dimensions: { css: { cell: { width: 8, height } } } },
  };
  const term = {
    _core: core,
    onResize: subscribe(listeners.resize),
    onRender: subscribe(listeners.render),
  } as unknown as Terminal;
  const setHeight = (h: number) => {
    core._renderService.dimensions.css.cell.height = h;
  };
  const fire = (kind: "resize" | "render") => listeners[kind].forEach((cb) => cb());
  return { term, viewport, listeners, setHeight, fire };
}

describe("realignScrollArea", () => {
  it("forgets the last recorded row and syncs the viewport", () => {
    const { term, viewport } = stubTerminal(17);
    expect(realignScrollArea(term)).toBe(true);
    expect(viewport._latestYDisp).toBeUndefined();
    expect(viewport._sync).toHaveBeenCalledTimes(1);
  });

  it("is a no-op when the private viewport is missing", () => {
    expect(realignScrollArea({} as unknown as Terminal)).toBe(false);
  });
});

describe("keepScrollAreaAligned", () => {
  it("re-aligns once when the row height changes, on resize or render", () => {
    const { term, viewport, setHeight, fire } = stubTerminal(17);
    keepScrollAreaAligned(term);

    fire("render");
    fire("resize");
    expect(viewport._sync).not.toHaveBeenCalled();

    setHeight(21);
    fire("resize");
    fire("render");
    expect(viewport._sync).toHaveBeenCalledTimes(1);

    setHeight(15);
    fire("render");
    expect(viewport._sync).toHaveBeenCalledTimes(2);
  });

  it("skips an unmeasured (zero) row height", () => {
    const { term, viewport, setHeight, fire } = stubTerminal(17);
    keepScrollAreaAligned(term);
    setHeight(0);
    fire("render");
    expect(viewport._sync).not.toHaveBeenCalled();
  });

  it("stops watching once disposed", () => {
    const { term, viewport, listeners, setHeight, fire } = stubTerminal(17);
    keepScrollAreaAligned(term).dispose();
    expect(listeners.resize).toHaveLength(0);
    expect(listeners.render).toHaveLength(0);
    setHeight(21);
    fire("render");
    expect(viewport._sync).not.toHaveBeenCalled();
  });

  it("finds the private viewport on a real opened xterm (upgrade guard)", () => {
    const term = new Terminal();
    const host = document.createElement("div");
    document.body.appendChild(host);
    term.open(host);
    try {
      expect(realignScrollArea(term)).toBe(true);
      expect(term.buffer.active.viewportY).toBe(0);
    } finally {
      term.dispose();
      host.remove();
    }
  });
});
