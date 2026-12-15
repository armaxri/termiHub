import { act } from "react";

/** One entry of the serial Port field's detected-port list, as shown. */
export interface ListedSerialPort {
  /** The path put into the field when the entry is picked. */
  value: string;
  /** The device line under the path, or `null` when the OS reported none. */
  description: string | null;
  /** The entry's main line: the path, with " (new)" for a just-plugged port. */
  label: string;
}

/**
 * Open the serial Port field's list with its chevron (#7455), read the
 * entries, and close it again. An empty list (chevron disabled) reads `[]`.
 * The list is portalled, so it is looked up in the whole document.
 */
export function readSerialPortList(testIdBase = "field-port"): ListedSerialPort[] {
  const toggle = document.querySelector<HTMLButtonElement>(`[data-testid="${testIdBase}-toggle"]`);
  if (!toggle) throw new Error(`no ${testIdBase}-toggle chevron rendered`);
  if (toggle.disabled) return [];
  act(() => toggle.click());
  const listbox = document.querySelector(`[data-testid="${testIdBase}-listbox"]`);
  const entries = Array.from(listbox?.querySelectorAll<HTMLElement>('[role="option"]') ?? []).map(
    (option) => ({
      value: option.getAttribute("data-value") ?? "",
      description: option.querySelector(".ui-combobox__option-desc")?.textContent ?? null,
      label: option.querySelector(".ui-combobox__option-label")?.textContent ?? "",
    })
  );
  act(() => toggle.click());
  return entries;
}

/** Just the paths of {@link readSerialPortList}. */
export function readSerialPortPaths(testIdBase = "field-port"): string[] {
  return readSerialPortList(testIdBase).map((entry) => entry.value);
}
