/**
 * The terminal's hover tooltip (#9861): a link, a command mark or an automation
 * badge in the output explains itself in the shared, themed Tooltip, over an
 * anchor that takes neither the pointer nor the focus, so the terminal keeps
 * its keys and its clicks.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import {
  hideTerminalHoverTip,
  showTerminalHoverTip,
  useTerminalHoverTipStore,
} from "@/services/terminalHoverTip";
import { TerminalHoverTooltip } from "./TerminalHoverTooltip";

const ANCHOR = { left: 40, top: 60, width: 1, height: 17 };

describe("TerminalHoverTooltip", () => {
  let container: HTMLDivElement;
  let root: Root;
  let textarea: HTMLTextAreaElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    // Stands in for xterm's hidden textarea, which holds the keyboard focus.
    textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    textarea.focus();
    root = createRoot(container);
    act(() => root.render(withTooltip(<TerminalHoverTooltip delayMs={0} />)));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    textarea.remove();
    useTerminalHoverTipStore.setState({ tip: null });
  });

  const tooltip = () => document.querySelector('[role="tooltip"]');

  it("shows the hovered link's text in the shared tooltip and closes on leave", () => {
    const term = {};
    act(() => showTerminalHoverTip(term, "https://x.example/ · Ctrl+click to open", ANCHOR));
    expect(tooltip()?.textContent).toBe("https://x.example/ · Ctrl+click to open");
    expect(document.querySelector(".ui-tooltip__content")).not.toBeNull();
    act(() => hideTerminalHoverTip(term));
    expect(tooltip()).toBeNull();
  });

  it("anchors at the link without taking the pointer or the focus", () => {
    act(() => showTerminalHoverTip({}, "link", ANCHOR));
    const anchor = container.querySelector<HTMLElement>("[data-testid='terminal-hover-anchor']");
    expect(anchor).not.toBeNull();
    expect(anchor!.style.position).toBe("fixed");
    expect(anchor!.style.left).toBe("40px");
    expect(anchor!.style.top).toBe("60px");
    expect(anchor!.style.height).toBe("17px");
    expect(anchor!.style.pointerEvents).toBe("none");
    expect(anchor!.getAttribute("aria-hidden")).toBe("true");
    expect(anchor!.hasAttribute("tabindex")).toBe(false);
    expect(document.activeElement).toBe(textarea);
  });

  it("never uses a native title", () => {
    act(() => showTerminalHoverTip({}, "link", ANCHOR));
    expect(document.querySelector("[title]")).toBeNull();
  });

  it("waits the app's tooltip delay before it opens", () => {
    act(() => root.render(withTooltip(<TerminalHoverTooltip delayMs={60_000} />)));
    act(() => showTerminalHoverTip({}, "link", ANCHOR));
    expect(tooltip()).toBeNull();
  });
});
