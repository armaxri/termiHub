/**
 * The terminal's hover tip (#9861): the one place a link, a command mark or an
 * automation badge in terminal output says what it is, drawn by the shared
 * Tooltip instead of a native `title=`.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  attachTerminalHoverTip,
  hideTerminalHoverTip,
  showTerminalHoverTip,
  terminalHoverTipText,
  useTerminalHoverTipStore,
} from "./terminalHoverTip";

const ANCHOR = { left: 10, top: 20, width: 1, height: 16 };

afterEach(() => useTerminalHoverTipStore.setState({ tip: null }));

describe("terminal hover tip", () => {
  it("shows a text for its terminal and hides it again", () => {
    const term = {};
    showTerminalHoverTip(term, "https://x.example/ · Ctrl+click to open", ANCHOR);
    expect(terminalHoverTipText(term)).toBe("https://x.example/ · Ctrl+click to open");
    expect(useTerminalHoverTipStore.getState().tip?.anchor).toEqual(ANCHOR);
    hideTerminalHoverTip(term);
    expect(terminalHoverTipText(term)).toBeNull();
  });

  it("is per terminal: another terminal's hide leaves it", () => {
    const a = {};
    const b = {};
    showTerminalHoverTip(a, "a", ANCHOR);
    hideTerminalHoverTip(b);
    expect(terminalHoverTipText(a)).toBe("a");
    expect(terminalHoverTipText(b)).toBeNull();
  });

  it("hides only the source that showed it when a source is named", () => {
    const term = {};
    showTerminalHoverTip(term, "link", ANCHOR, "link");
    hideTerminalHoverTip(term, "mark");
    expect(terminalHoverTipText(term)).toBe("link");
    hideTerminalHoverTip(term, "link");
    expect(terminalHoverTipText(term)).toBeNull();
  });

  it("closes when the terminal scrolls", () => {
    let scrolled: (() => void) | null = null;
    const term = {
      onScroll: (cb: () => void) => {
        scrolled = cb;
        return { dispose: () => {} };
      },
    };
    showTerminalHoverTip(term, "mark", ANCHOR);
    expect(scrolled).not.toBeNull();
    scrolled!();
    expect(terminalHoverTipText(term)).toBeNull();
  });

  describe("on an element in the output", () => {
    it("shows on hover and on focus, hides on leave and on blur", () => {
      const term = {};
      const el = document.createElement("div");
      attachTerminalHoverTip(el, term, "Command failed · exit code 2");

      el.dispatchEvent(new MouseEvent("mouseenter"));
      expect(terminalHoverTipText(term)).toBe("Command failed · exit code 2");
      el.dispatchEvent(new MouseEvent("mouseleave"));
      expect(terminalHoverTipText(term)).toBeNull();

      el.dispatchEvent(new FocusEvent("focus"));
      expect(terminalHoverTipText(term)).toBe("Command failed · exit code 2");
      el.dispatchEvent(new FocusEvent("blur"));
      expect(terminalHoverTipText(term)).toBeNull();
    });

    it("takes the newest text when attached again, without a second listener", () => {
      const term = {};
      const el = document.createElement("div");
      attachTerminalHoverTip(el, term, "old");
      attachTerminalHoverTip(el, term, "new");
      const shown: string[] = [];
      const unsubscribe = useTerminalHoverTipStore.subscribe((s) => {
        if (s.tip) shown.push(s.tip.text);
      });
      el.dispatchEvent(new MouseEvent("mouseenter"));
      unsubscribe();
      expect(shown).toEqual(["new"]);
    });

    it("leaves a tip another source shows when the pointer leaves the element", () => {
      const term = {};
      const el = document.createElement("div");
      attachTerminalHoverTip(el, term, "mark");
      showTerminalHoverTip(term, "link", ANCHOR, "link");
      el.dispatchEvent(new MouseEvent("mouseleave"));
      expect(terminalHoverTipText(term)).toBe("link");
    });

    it("never sets a native title", () => {
      const el = document.createElement("div");
      attachTerminalHoverTip(el, {}, "mark");
      el.dispatchEvent(new MouseEvent("mouseenter"));
      expect(el.hasAttribute("title")).toBe(false);
    });
  });
});
