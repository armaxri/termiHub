import React, { act } from "react";
import { TooltipProvider } from "@/components/ui/Tooltip";

/**
 * Wrap a subtree in a zero-delay {@link TooltipProvider} so the shared Tooltip
 * primitive finds its provider and reveals content synchronously in tests.
 *
 * This replaces the byte-identical `withTooltip` helper that was previously
 * redefined in every tooltip-touching component test.
 *
 * @param ui - The React element(s) to wrap.
 * @returns The element wrapped in a zero-delay tooltip provider.
 */
export function withTooltip(ui: React.ReactElement): React.ReactElement {
  return <TooltipProvider delayDuration={0}>{ui}</TooltipProvider>;
}

/**
 * The text of the shared Tooltip on `trigger`, or `null` when it has none.
 * Focuses the trigger the way Radix listens for it, reads the `role="tooltip"`
 * node it renders for screen readers (lines of a multi-line tooltip joined by
 * "\n"), then blurs it again so the next read starts closed. Needs the
 * {@link withTooltip} provider.
 *
 * @param trigger - The element the tooltip describes.
 * @returns The tooltip's text, or `null`.
 */
export function tooltipOf(trigger: Element | null): string | null {
  if (!trigger) return null;
  act(() => {
    trigger.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  });
  const node = document.querySelector('[role="tooltip"]');
  const lines = node ? [...node.querySelectorAll(".ui-tooltip__line")] : [];
  const text = lines.length
    ? lines.map((line) => line.textContent ?? "").join("\n")
    : (node?.textContent ?? null);
  act(() => {
    trigger.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  return text;
}
