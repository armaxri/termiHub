/**
 * One DOM element per network tool tab (#6873), the way terminals keep one
 * xterm element per tab: the tab's panel is rendered into it once (see
 * {@link NetworkToolHost}), and whichever slot shows the tab (the tab's own
 * pane or the zoom overlay) adopts the element. Zooming or moving the tab
 * moves the element, so the tool's form, results and running stream survive.
 */

const elements = new Map<string, HTMLDivElement>();

/** The element a network tool tab's panel renders into; created on first use. */
export function networkToolElement(tabId: string): HTMLDivElement {
  let el = elements.get(tabId);
  if (!el) {
    el = document.createElement("div");
    el.className = "network-tool-element";
    el.dataset.tabId = tabId;
    elements.set(tabId, el);
  }
  return el;
}

/** Forget a closed tab's element and take it out of the document. */
export function releaseNetworkToolElement(tabId: string): void {
  elements.get(tabId)?.remove();
  elements.delete(tabId);
}

/** The tab ids that currently have an element (for the host's cleanup). */
export function networkToolElementIds(): string[] {
  return [...elements.keys()];
}
