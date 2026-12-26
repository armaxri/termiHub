/**
 * #9192: the status cell is capped at 16em, so a long status such as "Waiting
 * for ci@build.example.com (SFTP) to reconnect" is cut. The full row label must
 * stay reachable: in the DOM (the accessible name) and in the shared tooltip
 * when it is cut, never the engine's raw message in its place.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TransferEntryRow } from "./TransferEntry";
import { TooltipProvider } from "@/components/ui";
import type { TransferEntry } from "@/types/transfer";

const HOST = "ci@build.example.com (SFTP)";
const LABEL = `Waiting for ${HOST} to reconnect`;
const ENGINE = "Waiting for the connection to come back";

function waitingEntry(): TransferEntry {
  return {
    id: "t1",
    sessionId: "sess-a",
    direction: "download",
    name: "release-notes.pdf",
    path: "/srv/app/release-notes.pdf",
    state: "paused",
    transferred: 512,
    totalBytes: 2048,
    percent: 25,
    speedBytesPerSec: null,
    etaSeconds: null,
    updatedAt: 0,
    error: ENGINE,
    errorCode: "connection_lost",
  };
}

let container: HTMLDivElement;
let root: Root;

function render(compact = false) {
  act(() => {
    root.render(
      <TooltipProvider>
        <TransferEntryRow
          entry={waitingEntry()}
          host={HOST}
          compact={compact}
          onPause={vi.fn()}
          onResume={vi.fn()}
          onCancel={vi.fn()}
          onRetry={vi.fn()}
          onRemove={vi.fn()}
        />
      </TooltipProvider>
    );
  });
}

function statusText(): HTMLElement {
  return container.querySelector(
    '[data-testid="transfer-row-status"] .transfer-row__status-text'
  ) as HTMLElement;
}

/** Give the text a fake layout that clips it: wider content than its box. */
function clip(el: HTMLElement) {
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: 400 });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: 180 });
}

function hoverClipped() {
  let el = statusText();
  clip(el);
  act(() => {
    el.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
  });
  // The tooltip root mounts on the first clipped hover; re-query the text.
  el = statusText();
  clip(el);
  act(() => {
    el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  });
}

function tooltipText(): string | null {
  return document.querySelector('[role="tooltip"]')?.textContent ?? null;
}

describe("TransferEntryRow status label (#9192)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it.each([false, true])(
    "a cut waiting status names the full label in its tooltip (compact=%s)",
    (compact) => {
      render(compact);
      const status = container.querySelector('[data-testid="transfer-row-status"]')!;
      // The whole label is in the DOM, so a screen reader hears it uncut.
      expect(status.textContent).toBe(LABEL);
      // The engine's raw words are not what a hover shows instead of the label.
      expect(status.getAttribute("title")).not.toBe(ENGINE);
      expect(container.querySelector(`[title="${ENGINE}"]`)).toBeNull();
      hoverClipped();
      expect(tooltipText()).toContain(LABEL);
    }
  );
});
