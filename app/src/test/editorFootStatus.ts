/**
 * Checks of an editor's footer status line (#9665, #9713): the shared
 * `ModalFootStatus` row inside the footer's actions row, and the one icon rule
 * (a "Still needed" line carries the info icon, a plain note none).
 */
import { expect } from "vitest";

/** The line is the shared full-width row, a direct item of the actions row. */
export function expectOwnStatusRow(note: Element | null, actions: Element | null): void {
  expect(note, "the footer has a status line").not.toBeNull();
  expect(note!.classList.contains("ui-modal__foot-status")).toBe(true);
  expect(note!.parentElement).toBe(actions);
}

/** The "Still needed" line reads with the info icon, as in every editor. */
export function expectInfoIcon(note: Element | null): void {
  const status = note?.querySelector('.ui-inline-status[data-kind="info"]');
  expect(status, "the line is an info InlineStatus").not.toBeNull();
  expect(status!.querySelector(".ui-inline-status__icon")).not.toBeNull();
}

/** A plain note (when it starts, what a save does) has no icon. */
export function expectNoIcon(note: Element | null): void {
  expect(note?.querySelector(".ui-inline-status__icon")).toBeNull();
}
