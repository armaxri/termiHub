/**
 * Keyboard shortcuts that came back with a backup restore (#8935).
 *
 * A restore stages `settings.json` with the backup's `keybindingOverrides`
 * and marks them `pendingKeybindingRestore`, naming the platform the backup
 * was made on. On the next start they are checked exactly like an
 * **Import shortcuts** file (#8911): a Mac backup's Cmd becomes Ctrl on
 * Windows or Linux (and back) with {@link convertKeybindingEntries}, and
 * {@link planKeybindingImport} drops unknown actions, keys the recorder
 * refuses and keys another action holds. Only the entries the plan applies
 * are kept; the rest are reported once.
 */

import type { AppSettings } from "@/types/connection";
import type { KeybindingOverrideEntry } from "@/types/keybindings";
import {
  type KeybindingImportPlan,
  type KeybindingPlatform,
  type ModifierConversion,
  convertKeybindingEntries,
  countMetaEntries,
  currentKeybindingPlatform,
  modifierConversionFor,
  planKeybindingImport,
} from "@/services/keybindingIo";

const PLATFORMS: readonly KeybindingPlatform[] = ["mac", "windows", "linux"];

/** What checking restored shortcuts did. */
export interface RestoredKeybindings {
  /** The overrides to keep: the plan's changes, converted when needed. */
  entries: KeybindingOverrideEntry[];
  /** The conversion applied, `null` when none was needed or known. */
  conversion: ModifierConversion | null;
  /** The plan the kept entries come from. */
  plan: KeybindingImportPlan;
  /**
   * For a backup from before the platform field restored on Windows or
   * Linux: how many kept entries use Cmd, which lands on the Windows or
   * Super key here. `0` otherwise.
   */
  unknownPlatformMeta: number;
}

/** The platform a restore mark names, or `null` when it names none we know. */
function markedPlatform(platform: string | null | undefined): KeybindingPlatform | null {
  return PLATFORMS.find((p) => p === platform) ?? null;
}

/**
 * Check `entries` restored from a backup made on `platform` (`null` for a
 * backup from before the field) for this platform `to`. Pure: nothing is
 * applied or saved.
 */
export function checkRestoredKeybindings(
  entries: readonly KeybindingOverrideEntry[],
  platform: string | null | undefined,
  to: KeybindingPlatform = currentKeybindingPlatform()
): RestoredKeybindings {
  const from = markedPlatform(platform);
  const conversion = modifierConversionFor(from, to);
  const converted = conversion ? convertKeybindingEntries(entries, conversion) : [...entries];
  const plan = planKeybindingImport(converted);
  const kept = plan.changes.map((c) => c.entry);
  const unknownPlatformMeta = from === null && to !== "mac" ? countMetaEntries(kept) : 0;
  return { entries: kept, conversion, plan, unknownPlatformMeta };
}

/** "1 shortcut" / "3 shortcuts". */
function shortcuts(n: number): string {
  return `${n} shortcut${n === 1 ? "" : "s"}`;
}

/** The report of a check, for a toast: `null` when there is nothing to say. */
export interface RestoredKeybindingsReport {
  title: string;
  description?: string;
  /** One line per skipped entry: "<action>: <after> — <why>". */
  details: string[];
}

/**
 * What to tell the user about `result`, or `null` when the shortcuts came
 * back unchanged.
 */
export function restoredKeybindingsReport(
  result: RestoredKeybindings
): RestoredKeybindingsReport | null {
  const { conversion, plan, unknownPlatformMeta } = result;
  const details = [
    ...plan.skipped.map((s) => `${s.label}: ${s.after} — ${s.text}`),
    ...plan.conflicts.map((c) => `${c.label}: ${c.after} — already used by ${c.otherLabel}.`),
  ];
  const skipped = details.length;
  if (conversion === null && skipped === 0 && unknownPlatformMeta === 0) return null;

  const parts: string[] = [];
  if (conversion === "cmd-to-ctrl") parts.push("The backup comes from a Mac: Cmd is now Ctrl.");
  if (conversion === "ctrl-to-cmd")
    parts.push("The backup comes from Windows or Linux: Ctrl is now Cmd.");
  if (unknownPlatformMeta > 0) {
    parts.push(
      `${shortcuts(unknownPlatformMeta)} use${unknownPlatformMeta === 1 ? "s" : ""} Cmd, which is ` +
        "the Windows or Super key here. Check them in Settings ▸ Keyboard."
    );
  }
  if (skipped > 0) {
    parts.push(`Skipped ${shortcuts(skipped)} this computer can't use; they keep their default.`);
  }
  return {
    title: `Restored ${shortcuts(result.entries.length)}`,
    description: parts.join(" "),
    details,
  };
}

/**
 * The settings with their restored shortcuts settled: only the kept entries,
 * and the restore mark cleared.
 */
export function settleRestoredKeybindings(
  settings: AppSettings,
  kept: readonly KeybindingOverrideEntry[]
): AppSettings {
  const { pendingKeybindingRestore: _mark, ...rest } = settings;
  return { ...rest, keybindingOverrides: kept.length > 0 ? [...kept] : undefined };
}
