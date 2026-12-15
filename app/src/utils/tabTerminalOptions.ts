/**
 * The per-tab terminal options a tab takes from its connection (#7132).
 *
 * A connection's `terminalOptions` are copied into the tab's entry in
 * `appStore.tabTerminalOptions`, which the terminal reads: font, line height,
 * scrollback, cursor, line ending (#7110), log to file and its timestamps
 * (#1960) and the syntax-highlighting override (#1696). Only
 * `horizontalScrolling` and `color` stay out: the store tracks those per tab in
 * `tabHorizontalScrolling` and `tabColors`.
 *
 * Every other field is copied, so an option added to `TerminalOptions` later
 * reaches the tab without touching each place a tab is opened.
 */
import type { TerminalOptions } from "@/types/terminal";

/**
 * The tab's terminal options from a connection's `options`: everything but
 * `horizontalScrolling` and `color`, without unset (`undefined`/`null`) values
 * and without an empty font family (which means "use the global font").
 */
export function tabTerminalOptionsFrom(
  options: TerminalOptions | null | undefined
): TerminalOptions {
  if (!options) return {};
  const { horizontalScrolling: _scrolling, color: _color, ...perTab } = options;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(perTab)) {
    if (value === undefined || value === null) continue;
    if (key === "fontFamily" && value === "") continue;
    out[key] = value;
  }
  return out as TerminalOptions;
}

/** Whether `options` holds any per-tab terminal option. */
export function hasTabTerminalOptions(options: TerminalOptions | null | undefined): boolean {
  return !!options && Object.keys(options).length > 0;
}
