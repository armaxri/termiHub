/**
 * #6983: Radix wraps a tooltip's content in a positioning `<div>`
 * (`[data-radix-popper-content-wrapper]`) of the same size. #6711 made the
 * content click-through but not that wrapper, so a "More actions" tooltip left
 * showing over the "…" of the row above caught the click meant for it.
 *
 * jsdom does no hit testing, so this pins the contract in two halves: ui.css
 * has a click-through rule for the wrapper, and that rule's selector matches
 * the wrapper a real {@link Tooltip} renders, but not the wrapper of the
 * interactive "?" {@link HelpTip}, whose text is selected and links followed.
 * The rendered hit test lives in tests/visual/tooltipHitTest.spec.ts.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { Tooltip, TooltipProvider } from "./Tooltip";
import { HelpTip } from "./HelpTip";

const WRAPPER = "[data-radix-popper-content-wrapper]";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "ui.css"), "utf8");
const code = css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Every selector in ui.css that styles a popper wrapper `pointer-events: none`. */
function clickThroughWrapperSelectors(): string[] {
  const selectors: string[] = [];
  for (const [, selector, body] of code.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (!/pointer-events:\s*none\s*!important/.test(body)) continue;
    for (const one of selector.split(",").map((s) => s.trim())) {
      if (one.startsWith(WRAPPER)) selectors.push(one);
    }
  }
  return selectors;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ui/Tooltip: the popper wrapper never takes a click (#6983)", () => {
  it("ui.css has a click-through rule for the tooltip's wrapper", () => {
    const selectors = clickThroughWrapperSelectors();
    expect(selectors.length).toBeGreaterThan(0);
    // Scoped to tooltips: a bare wrapper rule would make every menu,
    // select and popover click-through too.
    for (const selector of selectors) expect(selector).toContain(".ui-tooltip__content");
  });

  it("the rule matches the wrapper a showing tooltip renders", () => {
    act(() =>
      root.render(
        <TooltipProvider delayDuration={0}>
          <Tooltip content="More actions" side="top" open data-testid="tt">
            <button aria-label="More actions">…</button>
          </Tooltip>
        </TooltipProvider>
      )
    );
    const content = document.querySelector('[data-testid="tt"]');
    expect(content).toBeTruthy();
    const wrapper = content!.closest(WRAPPER);
    expect(wrapper).toBeTruthy();
    // The content is the wrapper's direct child, as the `>` in the rule needs.
    expect(content!.parentElement).toBe(wrapper);
    const selectors = clickThroughWrapperSelectors();
    expect(selectors.some((s) => wrapper!.matches(s))).toBe(true);
  });

  it("the interactive help popover keeps its clicks", () => {
    act(() =>
      root.render(
        <HelpTip name="Font size" data-testid="tip">
          Between 8 and 32 points.
        </HelpTip>
      )
    );
    const trigger = document.querySelector<HTMLElement>('[data-testid="tip"]')!;
    act(() => trigger.click());
    const content = document.querySelector('[data-testid="tip-content"]');
    expect(content).toBeTruthy();
    const wrapper = content!.closest(WRAPPER);
    expect(wrapper).toBeTruthy();
    const selectors = clickThroughWrapperSelectors();
    expect(selectors.some((s) => wrapper!.matches(s))).toBe(false);
  });
});
