/**
 * The bridge's `select` verb on the shared editable combobox (#9505): the
 * detected-target picker (a WSL distribution, a container) is an input with
 * `role="combobox"` whose options open from a chevron, not a `<select>`.
 * Picking is done as a user does it: open the list, click the option.
 */

import { clock } from "@/utils/clock";

/** Whether `el` is the input of the shared `Combobox` primitive. */
export function isComboboxInput(el: Element): el is HTMLInputElement {
  return el instanceof HTMLInputElement && el.getAttribute("role") === "combobox";
}

/** The open listbox's option with `value`, if listed. */
function findOption(doc: Document, input: HTMLInputElement, value: string): HTMLElement | null {
  const listId = input.getAttribute("aria-controls");
  const list = listId ? doc.getElementById(listId) : null;
  if (!list) return null;
  return (
    [...list.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (o) => o.getAttribute("data-value") === value
    ) ?? null
  );
}

/** Resolve after `ms` milliseconds. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => clock.setTimeout(resolve, ms));
}

/**
 * Open `input`'s list from its chevron (`<testId>-toggle`) and click the option
 * with `value`. Returns `null` on success, else why it failed — the list is
 * then closed again so a retry starts clean.
 */
export async function pickComboboxOption(
  input: HTMLInputElement,
  testId: string,
  value: string,
  budgetMs: number
): Promise<string | null> {
  const doc = input.ownerDocument;
  const toggle = doc.querySelector<HTMLButtonElement>(`[data-testid="${testId}-toggle"]`);
  if (!toggle) return `combobox data-testid="${testId}" has no list toggle`;
  if (toggle.disabled) return `combobox data-testid="${testId}" lists no options yet`;
  if (input.getAttribute("aria-expanded") !== "true") toggle.click();
  const deadline = clock.now() + budgetMs;
  for (;;) {
    const option = findOption(doc, input, value);
    if (option) {
      option.click();
      return null;
    }
    if (clock.now() >= deadline) break;
    await pause(25);
  }
  if (input.getAttribute("aria-expanded") === "true") toggle.click();
  return `option "${value}" not listed in combobox data-testid="${testId}"`;
}

/** The values `input`'s list offers, read by opening it and closing it again. */
export async function comboboxOptionValues(
  input: HTMLInputElement,
  testId: string,
  budgetMs: number
): Promise<string[]> {
  const doc = input.ownerDocument;
  const toggle = doc.querySelector<HTMLButtonElement>(`[data-testid="${testId}-toggle"]`);
  if (!toggle || toggle.disabled) return [];
  const wasOpen = input.getAttribute("aria-expanded") === "true";
  if (!wasOpen) toggle.click();
  const deadline = clock.now() + budgetMs;
  let listId = input.getAttribute("aria-controls");
  while (!listId && clock.now() < deadline) {
    await pause(25);
    listId = input.getAttribute("aria-controls");
  }
  const list = listId ? doc.getElementById(listId) : null;
  const values = list
    ? [...list.querySelectorAll('[role="option"]')].map((o) => o.getAttribute("data-value") ?? "")
    : [];
  if (!wasOpen && input.getAttribute("aria-expanded") === "true") toggle.click();
  return values;
}
