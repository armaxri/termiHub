/**
 * The toast stack in the F6 cycle (#8590): visited only while a toast shows,
 * entered on the newest toast's action, and left again by the next F6.
 *
 * The stack is plain DOM shaped like sonner's (`[data-sonner-toast]` items,
 * newest first, `[data-action]` buttons) inside the hub's `toast-region`.
 */
import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("@/store/appStore", () => ({
  useAppStore: { getState: () => ({}) },
  getActiveTab: () => null,
}));

vi.mock("@/store/layoutSelectors", () => ({
  getActivePanelId: () => null,
}));

import { cycleLandmarkFocus, focusLandmarkRegion } from "./landmarkFocus";

interface Toast {
  id: string;
  action?: boolean;
  visible?: boolean;
}

/** One sonner toast: a close button, and an action when asked for. */
function toastHtml({ id, action = false, visible = true }: Toast): string {
  return `<li data-sonner-toast data-visible="${visible}" data-removed="false">
    <button id="${id}-close" data-close-button aria-label="Close">x</button>
    <div data-title>${id}</div>
    ${action ? `<button id="${id}-action" data-button data-action>Retry</button>` : ""}
  </li>`;
}

/** The shell plus a toast stack holding `toasts`, newest first (as sonner orders it). */
function renderShell(toasts: Toast[], moreRow = false): void {
  document.body.innerHTML = `
    <nav class="activity-bar"><button id="ab" class="activity-bar__item activity-bar__item--active">C</button></nav>
    <main class="terminal-view"><button id="term">Broadcast</button></main>
    <div class="restore-safety" role="region"><button id="restore">Undo restore</button></div>
    <footer class="status-bar"><button id="status">Window 1</button></footer>
    <div data-testid="toast-region">
      <section aria-live="polite" tabindex="-1">
        ${toasts.length ? `<ol data-sonner-toaster tabindex="-1">${toasts.map(toastHtml).join("")}</ol>` : ""}
      </section>
      ${moreRow ? `<button id="more">2 more</button>` : ""}
    </div>
  `;
}

const byId = (id: string) => document.getElementById(id) as HTMLElement;
const activeId = () => (document.activeElement as HTMLElement | null)?.id;
const stack = () => document.querySelector("[data-testid='toast-region']") as Element;

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the toast stack in the F6 cycle (#8590)", () => {
  it("follows the floating notices, before the status bar, and is left by the next F6", () => {
    renderShell([{ id: "t1", action: true }]);
    byId("restore").focus();

    expect(cycleLandmarkFocus(1)).toBe("toasts");
    expect(activeId()).toBe("t1-action");
    expect(cycleLandmarkFocus(1)).toBe("status-bar");
    expect(cycleLandmarkFocus(-1)).toBe("toasts");
    expect(cycleLandmarkFocus(-1)).toBe("restore-notice");
  });

  it("enters on the newest toast's action, not an older one or a Close button", () => {
    renderShell([
      { id: "new", action: true },
      { id: "old", action: true },
    ]);
    expect(focusLandmarkRegion("toasts", stack())).toBe(true);
    expect(activeId()).toBe("new-action");
  });

  it("enters on an older toast's action when the newest has none", () => {
    renderShell([{ id: "new" }, { id: "old", action: true }]);
    expect(focusLandmarkRegion("toasts", stack())).toBe(true);
    expect(activeId()).toBe("old-action");
  });

  it("falls back to a toast's close button when no toast has an action", () => {
    renderShell([{ id: "only" }]);
    expect(focusLandmarkRegion("toasts", stack())).toBe(true);
    expect(activeId()).toBe("only-close");
  });

  it("never enters a toast held back past the stack's capacity", () => {
    renderShell([{ id: "shown" }, { id: "held", action: true, visible: false }]);
    expect(focusLandmarkRegion("toasts", stack())).toBe(true);
    expect(activeId()).toBe("shown-close");
  });

  it("reaches the 'N more' row when it is all that shows", () => {
    renderShell([{ id: "held", action: true, visible: false }], true);
    expect(focusLandmarkRegion("toasts", stack())).toBe(true);
    expect(activeId()).toBe("more");
  });

  it("is skipped while no toast shows", () => {
    renderShell([]);
    byId("restore").focus();
    expect(cycleLandmarkFocus(1)).toBe("status-bar");
  });

  it("arrives with no relatedTarget, so sonner has no place to pull focus back to", () => {
    renderShell([{ id: "t1", action: true }]);
    byId("restore").focus();
    let from: EventTarget | null | undefined;
    byId("t1-action").addEventListener("focus", (e) => (from = e.relatedTarget));
    cycleLandmarkFocus(1);
    expect(from).toBeNull();
  });
});
