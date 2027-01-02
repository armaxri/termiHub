import type { AppSettings } from "@/types/connection";
import type { SettingsUpdate } from "@/components/Settings/GeneralSettings";

/**
 * A Settings page's `onChange` for a test that renders it with fixed
 * `settings`: resolves an updater (`(prev) => next`, #2680 / #10211) against
 * those settings and hands `record` the full document, so a test can assert
 * on the written settings whichever form the page uses.
 */
export function resolveAgainst(
  settings: AppSettings,
  record: (next: AppSettings) => void
): (update: SettingsUpdate) => void {
  return (update) => record(typeof update === "function" ? update(settings) : update);
}
