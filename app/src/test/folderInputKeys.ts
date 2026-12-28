/**
 * The shared check that a list's new-folder name field owns its keys (#9720):
 * a letter that starts a row's name (the list's type-ahead), Ctrl/Cmd+A (the
 * list's select-all), the arrows and Home/End stay in the field. Focus stays,
 * no key is taken (`preventDefault`), and no row gets selected.
 */
import { act } from "react";
import { expect } from "vitest";

/** The keys a list acts on that a text field must keep. */
const FIELD_KEYS: [string, KeyboardEventInit][] = [
  ["a", { ctrlKey: true }],
  ["a", { metaKey: true }],
  ["ArrowDown", {}],
  ["ArrowUp", {}],
  ["Home", {}],
  ["End", {}],
];

/**
 * Press, in `field`, each of `letters` (pick ones that start a row's name)
 * and every key of {@link FIELD_KEYS}, and expect the field to keep each one.
 */
export function expectFieldKeepsListKeys(field: HTMLElement, letters: string[]): void {
  expect(document.activeElement).toBe(field);
  const keys: [string, KeyboardEventInit][] = [
    ...letters.map((l): [string, KeyboardEventInit] => [l, {}]),
    ...FIELD_KEYS,
  ];
  for (const [key, init] of keys) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    act(() => {
      field.dispatchEvent(event);
    });
    const label = `${init.ctrlKey ? "Ctrl+" : ""}${init.metaKey ? "Cmd+" : ""}${key}`;
    expect(document.activeElement, `${label} moved focus out of the field`).toBe(field);
    expect(event.defaultPrevented, `${label} was taken from the field`).toBe(false);
    expect(
      document.querySelectorAll('[role="treeitem"][aria-selected="true"]').length,
      `${label} selected rows`
    ).toBe(0);
  }
}
