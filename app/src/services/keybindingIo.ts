/**
 * Import/export of keyboard-shortcut overrides as portable JSON files.
 *
 * These are pure helpers: serialising the current keybinding overrides into a
 * small versioned envelope, and validating/parsing such an envelope back into
 * overrides (with zod, #4386). File IO (the save/open dialogs) lives in the UI
 * layer; keeping the serialise/validate logic here makes it unit-testable in
 * isolation and mirrors `services/macroIo.ts` and `themes/themeIO.ts`.
 *
 * The overrides round-trip losslessly through the already-serialized
 * {@link KeybindingOverrideEntry} shape (`{ action, key }`) that the keybindings
 * service persists, so export → import restores exactly the same bindings.
 *
 * An import is planned before it is applied (#8911): the file's platform is
 * read so a Mac file's Cmd becomes Ctrl elsewhere (and back), and every entry
 * is checked like a recording — unknown actions, keys the recorder refuses and
 * keys another action holds are listed in the preview and never applied.
 */

import { z } from "zod";

import type { KeyCombo, KeybindingOverrideEntry } from "@/types/keybindings";
import {
  findKeybindingCollisions,
  formatActionBindings,
  formatBindingForDisplay,
  getDefaultBindings,
  getOverrides,
  isUnboundCombo,
  overrideRejection,
  parseBinding,
  serializeBinding,
  setOverrides,
  clearOverrides,
  staysWithShell,
  suggestedModifiersText,
  takeBinding,
} from "@/services/keybindings";
import { actionKeyRefusal } from "@/components/Settings/shortcutKeyRules";
import { modifierOnlyRejectionText } from "@/components/Settings/modifierOnlyRecorder";
import { UNSET_SHORTCUT_TEXT } from "@/components/KeyboardShortcuts/unsetShortcutText";
import { getPlatform } from "@/utils/platform";
import {
  type AssertExact,
  type ImportIssue,
  isRecord,
  nonBlankStringSchema,
  parseImportEnvelope,
} from "@/services/importEnvelope";
import { quoteName } from "@/utils/joinWords";

/**
 * Current version of the keybinding export envelope. Bump only on an
 * incompatible change to the on-disk shape; the parser rejects any other version
 * so a newer file fails loudly rather than importing as corrupt bindings.
 */
export const KEYBINDING_EXPORT_VERSION = 1;

/**
 * The stable, explicit on-disk shape for exported keyboard shortcuts. A versioned
 * wrapper around the override list — deliberately NOT the raw runtime state — so
 * the file format can evolve independently of the internal types.
 */
export interface KeybindingExportEnvelope {
  /** Envelope schema version; see {@link KEYBINDING_EXPORT_VERSION}. */
  version: number;
  /**
   * The platform the file was exported on (#8911). Optional when read, so a
   * file from before it still imports; it tells the importer whether `Cmd`
   * means the Command key (macOS) or should become `Ctrl`.
   */
  platform?: KeybindingPlatform;
  /** The exported keybinding overrides, in serialized `{ action, key }` form. */
  bindings: KeybindingOverrideEntry[];
}

/** The platform a shortcuts file was exported on, as the file names it. */
export type KeybindingPlatform = "mac" | "windows" | "linux";

const KEYBINDING_PLATFORMS = ["mac", "windows", "linux"] as const;

/** The running platform, as a shortcuts file names it. */
export function currentKeybindingPlatform(): KeybindingPlatform {
  const platform = getPlatform();
  return platform === "macos" ? "mac" : platform;
}

/**
 * Serialise keybinding overrides into a pretty-printed export envelope string
 * ready to write to a `.json` file, stamped with the exporting `platform`.
 */
export function serializeKeybindings(
  entries: KeybindingOverrideEntry[],
  platform: KeybindingPlatform = currentKeybindingPlatform()
): string {
  const envelope: KeybindingExportEnvelope = {
    version: KEYBINDING_EXPORT_VERSION,
    platform,
    bindings: entries,
  };
  return `${JSON.stringify(envelope, null, 2)}\n`;
}

/**
 * Schema for one override entry of an imported file (#4386). The `key` may be an
 * empty string (the serialized "unbound" sentinel), so only its type is checked,
 * not its emptiness. Unknown keys are stripped.
 */
const importedEntrySchema = z.object({ action: nonBlankStringSchema(), key: z.string() });
/* Drift guard: a new KeybindingOverrideEntry field fails `tsc` until covered here. */
const _entryExact: AssertExact<
  z.output<typeof importedEntrySchema>,
  KeybindingOverrideEntry
> = true;
void _entryExact;

/** Describe an issue inside entry `index` as `<location> <problem>`. */
function describeEntryIssue(
  _issue: ImportIssue,
  raw: unknown,
  index: number,
  path: PropertyKey[]
): string {
  const where = `binding at index ${index}`;
  if (!isRecord(raw)) return `${where} is not an object.`;
  if (path[0] === "action") return `${where} is missing an action.`;
  return `${where} (${quoteName(String(raw.action))}) is missing its key.`;
}

/**
 * Parse and validate an exported keyboard-shortcuts file, returning the override
 * entries it contains. Throws an `Error` with a human-readable, recoverable
 * message for malformed JSON, a missing/unsupported envelope version, or any
 * malformed entry — so a bad file never corrupts the current bindings, it just
 * surfaces a toast (the caller applies the result only after this returns).
 */
export function parseKeybindingEnvelope(json: string): KeybindingOverrideEntry[] {
  return parseImportEnvelope(json, {
    label: "keyboard-shortcuts",
    version: KEYBINDING_EXPORT_VERSION,
    listKey: "bindings",
    entry: importedEntrySchema,
    describeEntryIssue,
  });
}

/** A parsed shortcuts file: its entries and the platform it came from. */
export interface KeybindingFile {
  bindings: KeybindingOverrideEntry[];
  /** `null` for a file from before the field (#8911), or an unknown value. */
  platform: KeybindingPlatform | null;
}

/**
 * Parse a shortcuts file like {@link parseKeybindingEnvelope}, also reading
 * its optional `platform` (#8911). An unknown platform value reads as `null`
 * rather than failing the import: the bindings are still usable.
 */
export function parseKeybindingFile(json: string): KeybindingFile {
  const bindings = parseKeybindingEnvelope(json);
  const raw: unknown = JSON.parse(json);
  const value = isRecord(raw) ? raw.platform : undefined;
  const platform = KEYBINDING_PLATFORMS.find((p) => p === value) ?? null;
  return { bindings, platform };
}

/** Whether a binding uses the meta key (`Cmd` in the stored format). */
function usesMeta(binding: KeyCombo | KeyCombo[]): boolean {
  return (Array.isArray(binding) ? binding : [binding]).some((c) => c.meta);
}

/**
 * How an import should translate a file's primary modifier (#8911):
 * `"cmd-to-ctrl"` for a Mac file on Windows or Linux, `"ctrl-to-cmd"` for a
 * Windows or Linux file on a Mac, `null` when the platforms agree or the file
 * names none.
 */
export type ModifierConversion = "cmd-to-ctrl" | "ctrl-to-cmd";

/** The conversion a file from `from` needs on `to`, or `null` for none. */
export function modifierConversionFor(
  from: KeybindingPlatform | null,
  to: KeybindingPlatform = currentKeybindingPlatform()
): ModifierConversion | null {
  if (from === null || (from === "mac") === (to === "mac")) return null;
  return from === "mac" ? "cmd-to-ctrl" : "ctrl-to-cmd";
}

/** The label of a conversion's switch in the preview. */
export function modifierConversionLabel(conversion: ModifierConversion): string {
  return conversion === "cmd-to-ctrl" ? "Convert Cmd to Ctrl" : "Convert Ctrl to Cmd";
}

/** One combo with its primary modifier converted. */
function convertCombo(combo: KeyCombo, conversion: ModifierConversion): KeyCombo {
  if (conversion === "cmd-to-ctrl") {
    if (!combo.meta) return combo;
    const { meta: _meta, ...rest } = combo;
    return { ...rest, ctrl: true };
  }
  if (!combo.ctrl || combo.meta) return combo;
  const { ctrl: _ctrl, ...rest } = combo;
  return { ...rest, meta: true };
}

/**
 * `entries` with each binding's primary modifier converted (#8911). An entry
 * that only repeats the source platform's default becomes this platform's
 * default instead, so a key the platforms bind differently (Ctrl+Tab on a
 * Mac) is not turned into one the OS owns (Cmd+Tab).
 */
export function convertKeybindingEntries(
  entries: readonly KeybindingOverrideEntry[],
  conversion: ModifierConversion
): KeybindingOverrideEntry[] {
  const defaults = getDefaultBindings();
  return entries.map((entry) => {
    if (entry.key === "") return entry;
    const binding = defaults.find((b) => b.action === entry.action);
    const [sourceDefault, targetDefault] =
      conversion === "cmd-to-ctrl"
        ? [binding?.macDefault, binding?.winLinuxDefault]
        : [binding?.winLinuxDefault, binding?.macDefault];
    if (sourceDefault && targetDefault && serializeBinding(sourceDefault) === entry.key) {
      return { action: entry.action, key: serializeBinding(targetDefault) };
    }
    const parsed = parseBinding(entry.key);
    const converted = Array.isArray(parsed)
      ? parsed.map((c) => convertCombo(c, conversion))
      : convertCombo(parsed, conversion);
    return { action: entry.action, key: serializeBinding(converted) };
  });
}

/** Whether `entry` binds a key that uses the meta key (`Cmd`). */
export function entryUsesMeta(entry: KeybindingOverrideEntry): boolean {
  return entry.key !== "" && usesMeta(parseBinding(entry.key));
}

/** How many of `entries` use the meta key (`Cmd`). */
export function countMetaEntries(entries: readonly KeybindingOverrideEntry[]): number {
  return entries.filter(entryUsesMeta).length;
}

/** Why an imported entry is not applied. */
export type KeybindingSkipReason =
  | "unknown-action"
  | "unusable"
  | "terminal-key"
  /** A key without Ctrl, Alt or Cmd on an action that fires while typing (#9142). */
  | "no-modifier"
  | "old-default"
  | "duplicate";

/** One entry of an import, with what the action has now and would get. */
export interface KeybindingImportItem {
  /** The entry as it would be stored (after any conversion). */
  entry: KeybindingOverrideEntry;
  /** The action's label, or its id when this version has no such action. */
  label: string;
  /** What the action is bound to now ("not set" when nothing). */
  before: string;
  /** What the entry binds it to ("not set" for an unbind). */
  after: string;
}

/** An entry that is applied. */
export interface KeybindingImportChange extends KeybindingImportItem {
  /** Whether a focused terminal keeps the key for the shell (#8909). */
  staysWithShell: boolean;
}

/** An entry whose key another action holds: skipped unless the user takes it. */
export interface KeybindingImportConflict extends KeybindingImportItem {
  /** The action that holds the key. */
  other: string;
  otherLabel: string;
}

/** An entry that is never applied, with the reason. */
export interface KeybindingImportSkip extends KeybindingImportItem {
  reason: KeybindingSkipReason;
  /** The reason in words, for the preview. */
  text: string;
}

/** What an import would do, before anything changes (#8911). */
export interface KeybindingImportPlan {
  changes: KeybindingImportChange[];
  conflicts: KeybindingImportConflict[];
  skipped: KeybindingImportSkip[];
  /**
   * Actions with a custom binding now that the file does not set: the import
   * replaces every custom binding, so these go back to their default.
   */
  backToDefault: KeybindingImportItem[];
}

/** "Ctrl+K", or "not set" for an unbind. */
function describeBinding(binding: KeyCombo | KeyCombo[]): string {
  return isUnboundCombo(binding)
    ? UNSET_SHORTCUT_TEXT.toLowerCase()
    : formatBindingForDisplay(binding);
}

/** The action's current effective binding in words. */
function describeCurrent(action: string): string {
  return formatActionBindings(action) ?? UNSET_SHORTCUT_TEXT.toLowerCase();
}

/** Why a modifier-only action refuses `binding`, in the recorder's words. */
function unusableText(binding: KeyCombo | KeyCombo[]): string {
  if (isUnboundCombo(binding)) return modifierOnlyRejectionText("cannot-clear");
  const combos = Array.isArray(binding) ? binding : [binding];
  return modifierOnlyRejectionText(
    combos.length > 1 || combos.some((c) => c.key !== "") ? "non-modifier-key" : "too-few-modifiers"
  );
}

/** The reason an entry is skipped, in words. */
function skipText(reason: KeybindingSkipReason, binding: KeyCombo | KeyCombo[] | null): string {
  switch (reason) {
    case "unknown-action":
      return "No such action in this version.";
    case "unusable":
      return binding ? unusableText(binding) : "";
    case "terminal-key": {
      const first = Array.isArray(binding) ? binding[0] : binding;
      const key = first ? formatBindingForDisplay(first) : "";
      return `${key} on its own stays with terminal programs. Add ${suggestedModifiersText()}.`;
    }
    case "no-modifier": {
      const first = Array.isArray(binding) ? binding[0] : binding;
      const key = first ? formatBindingForDisplay(first) : "";
      return `${key} on its own would fire while you type. Add ${suggestedModifiersText()}.`;
    }
    case "old-default":
      return "Repeats an old default; the current default is used.";
    case "duplicate":
      return "Listed twice in the file; the first one is used.";
  }
}

/**
 * Plan importing `entries` (#8911): which entries change a binding, which take
 * a key another action holds, and which are skipped and why. Pure — nothing
 * changes until {@link applyKeybindingImport}.
 *
 * Each entry is checked like a recording: an unknown action, a chord a
 * modifier-only action refuses, a plain function key on an action that fires
 * in a terminal (#4773), a key without Ctrl, Alt or Cmd on an action that fires
 * while typing (#9142) and an old interface size default are skipped. The
 * rest are checked together with {@link findKeybindingCollisions}; while any
 * entry collides, the last one in the file that does is moved to the
 * conflicts, so of two entries on one key the first is kept.
 */
export function planKeybindingImport(
  entries: readonly KeybindingOverrideEntry[],
  { passthrough = true }: { passthrough?: boolean } = {}
): KeybindingImportPlan {
  const defaults = getDefaultBindings();
  const labelOf = (action: string) => defaults.find((b) => b.action === action)?.label ?? action;
  const skipped: KeybindingImportSkip[] = [];
  const accepted: { entry: KeybindingOverrideEntry; binding: KeyCombo | KeyCombo[] }[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    const binding = parseBinding(entry.key);
    const known = defaults.some((b) => b.action === entry.action);
    let reason: KeybindingSkipReason | null = null;
    if (!known) reason = "unknown-action";
    else if (seen.has(entry.action)) reason = "duplicate";
    else reason = overrideRejection(entry.action, binding);
    if (reason === null) {
      // The recorder's rules (#4773, #9142): the import takes no key it refuses.
      const refusal = actionKeyRefusal(entry.action, binding);
      if (refusal === "plain-function-key") reason = "terminal-key";
      else if (refusal === "no-modifier") reason = "no-modifier";
    }
    seen.add(entry.action);
    const item = {
      entry,
      label: labelOf(entry.action),
      before: known ? describeCurrent(entry.action) : "",
      after: describeBinding(binding),
    };
    if (reason !== null) skipped.push({ ...item, reason, text: skipText(reason, binding) });
    else accepted.push({ entry, binding });
  }

  const conflicts: KeybindingImportConflict[] = [];
  let kept = accepted;
  for (let left = accepted.length; left > 0; left--) {
    const collisions = findKeybindingCollisions(kept.map((k) => k.entry));
    const loser = [...kept].reverse().find((k) => collisions.has(k.entry.action));
    if (!loser) break;
    const other = collisions.get(loser.entry.action)?.others[0] ?? "";
    conflicts.unshift({
      entry: loser.entry,
      label: labelOf(loser.entry.action),
      before: describeCurrent(loser.entry.action),
      after: describeBinding(loser.binding),
      other,
      otherLabel: labelOf(other),
    });
    kept = kept.filter((k) => k !== loser);
  }

  const changes = kept.map(({ entry, binding }) => ({
    entry,
    label: labelOf(entry.action),
    before: describeCurrent(entry.action),
    after: describeBinding(binding),
    staysWithShell: passthrough && staysWithShell(entry.action, binding),
  }));
  const fileActions = new Set(entries.map((e) => e.action));
  const backToDefault = getOverrides()
    .filter((o) => !fileActions.has(o.action))
    .map((o) => ({
      entry: o,
      label: labelOf(o.action),
      before: describeCurrent(o.action),
      after: "default",
    }));
  return { changes, conflicts, skipped, backToDefault };
}

/**
 * Apply `plan` (#8911): replace the custom bindings with its changes, then
 * give each conflict in `take` its key, taking it from the action that holds
 * it. Returns how many entries were applied.
 */
export function applyKeybindingImport(
  plan: KeybindingImportPlan,
  take: ReadonlySet<string> = new Set()
): number {
  const entries = plan.changes.map((c) => c.entry);
  if (entries.length === 0) clearOverrides();
  else setOverrides(entries);
  const taken = plan.conflicts.filter((c) => take.has(c.entry.action));
  for (const conflict of taken)
    takeBinding(conflict.entry.action, parseBinding(conflict.entry.key));
  return entries.length + taken.length;
}

/** "Imported 9 shortcuts, skipped 3": the result of an import. */
export function importResultText(applied: number, skipped: number): string {
  const imported = `Imported ${applied} shortcut${applied === 1 ? "" : "s"}`;
  return skipped > 0 ? `${imported}, skipped ${skipped}` : imported;
}
