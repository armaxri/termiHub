import {
  fnKeyNote,
  formatActionBindings,
  formatBindingForDisplay,
  formatHotkeyForDisplay,
  getEffectiveCombo,
  isActionCustomized,
  isUnboundCombo,
  plusKeyNote,
} from "@/services/keybindings";
import type { KeyBinding, ShortcutCategory, ShortcutScope } from "@/types/keybindings";
import { isShortcutCategoryVisible } from "@/utils/experimentalTypes";
import { compareNames } from "@/utils/locale";
import type { Automation } from "@/types/generated/Automation";
import { hotkeyBindings, triggersArmed } from "@/components/AutomationSidebar/automationRowInfo";
import {
  AUTOMATIONS_GROUP_LABEL,
  SHORTCUT_CATEGORY_LABELS,
  SHORTCUT_CATEGORY_ORDER,
  SHORTCUT_SCOPE_HINTS,
} from "./shortcutCategories";
import {
  bindingMatchesQuery,
  shortcutMatchesQuery,
  type BindingMatchOptions,
} from "./shortcutSearch";
import { UNSET_SHORTCUT_TEXT } from "./unsetShortcutText";

/**
 * The one shortcut list (#9774): the shortcuts overlay, Settings ▸ Keyboard and
 * the HTML cheat sheet all list the same groups and rows from here, so an
 * action has the same name, group, scope hint, keys and "Changed" mark in each.
 */

/** A key of a row, as the lists show it. */
export interface ShortcutListKey {
  /** The binding the key belongs to: the row's own, or a second key's. */
  binding: KeyBinding;
  /** The key text on this platform, alternates included ("Cmd+P / Cmd+Shift+P"). */
  text: string;
  /**
   * Where the key works when the row has keys for both places ("in
   * terminals"), and layout notes such as the "+" key and fn (#9410, #9411).
   */
  note: string | null;
  /** The key is the one of a pair that also works in a focused terminal (#6478). */
  inTerminals: boolean;
}

/** One user-facing action: its own binding and the second keys it shares (#6478). */
export interface ShortcutListRow {
  /** The row's action (its first binding's). */
  action: string;
  /** The row's first binding. */
  binding: KeyBinding;
  /** Its bindings, the first one, then its second keys (`sameActionAs`). */
  members: KeyBinding[];
  /** The name every list shows: the short `displayLabel` when there is one. */
  name: string;
  /** Where the row works, or `null` when it works everywhere. */
  scopeHint: string | null;
  /** Its bound keys, the one that yields to a terminal first; empty = "Not set". */
  keys: ShortcutListKey[];
  /** One of its keys is one the user changed. */
  changed: boolean;
}

/** A group of rows, in the one order and with the one name (#9774). */
export interface ShortcutListGroup {
  category: ShortcutCategory;
  label: string;
  rows: ShortcutListRow[];
}

/** Options of {@link shortcutListModel}. */
export interface ShortcutListOptions {
  /** The shortcut search; empty lists every row. */
  query?: string;
  /** Whether experimental features are on; off hides their groups (#5365). */
  experimental?: boolean;
  /**
   * More filters on the bindings, e.g. "Changed only" (#8913). A row shows
   * when one of its bindings matches the search and passes this.
   */
  include?: (binding: KeyBinding) => boolean;
}

/**
 * Whether a binding has a key on this platform (#9775): its own default, an
 * alternate or one the user set, and not cleared. The overlay and the cheat
 * sheet pass this as `include` to list only the keys that exist; Settings ▸
 * Keyboard's "Not set" filter passes its opposite.
 */
export function isShortcutSet(binding: KeyBinding): boolean {
  return formatActionBindings(binding.action) !== null;
}

/**
 * How many actions (rows) have no key on this platform (#9775), the groups
 * of gated features aside: the count the overlay and the cheat sheet give
 * for the rows they leave out.
 */
export function unsetShortcutCount(
  bindings: readonly KeyBinding[],
  { experimental = false }: Pick<ShortcutListOptions, "experimental"> = {}
): number {
  return shortcutListModel(bindings, { experimental })
    .flatMap((g) => g.rows)
    .filter((row) => row.keys.length === 0).length;
}

/** Where a binding works, in the words every list uses, or `null` for everywhere. */
export function bindingScopeHint(binding: KeyBinding): string | null {
  return SHORTCUT_SCOPE_HINTS[binding.scope ?? "global"];
}

/**
 * The words and key text a binding is found by besides its names (#9143):
 * "not set" and its alias "unbound" (#8538), the "Changed" tag it shows and
 * its synonym "custom" (#8913, #8985), and the keys it shows.
 */
function shortcutSearchExtras(binding: KeyBinding): Required<BindingMatchOptions> {
  const effective = getEffectiveCombo(binding.action);
  const combo = effective ?? binding.winLinuxDefault;
  const unbound = isUnboundCombo(effective);
  const keyText = unbound
    ? ""
    : effective
      ? (formatActionBindings(binding.action) ?? "")
      : combo
        ? formatBindingForDisplay(combo)
        : "";
  const extraWords = [
    ...(unbound ? [`${UNSET_SHORTCUT_TEXT} unbound`] : []),
    ...(isActionCustomized(binding.action) ? ["changed", "custom"] : []),
  ];
  return { extraWords, keyTexts: keyText ? [keyText] : [] };
}

/** Whether a binding matches the one shortcut search, in every list alike. */
function shortcutMatches(binding: KeyBinding, query: string): boolean {
  if (!query.trim()) return true;
  return bindingMatchesQuery(binding, query, shortcutSearchExtras(binding));
}

/** Where a row works: everywhere when one of its keys does. */
function rowScope(members: KeyBinding[]): ShortcutScope {
  const scopes = members.map((b) => b.scope ?? "global");
  return scopes.includes("global") ? "global" : scopes[0];
}

/**
 * The keys of a row on the running platform: the user override when one
 * exists, else the platform default (#4711), alternates included (#5084).
 * When one key yields to a focused terminal and another works there too (F1
 * and Ctrl+F1), the second says "in terminals" (#6478). Unbound keys are left
 * out.
 */
function rowKeys(members: KeyBinding[]): ShortcutListKey[] {
  const yields = members.some((b) => b.scope === "yields-to-terminal");
  const ordered = yields
    ? [
        ...members.filter((b) => b.scope === "yields-to-terminal"),
        ...members.filter((b) => b.scope !== "yields-to-terminal"),
      ]
    : members;
  return ordered.flatMap((binding) => {
    const text = formatActionBindings(binding.action);
    if (text === null) return [];
    const inTerminals = yields && members.length > 1 && binding.scope !== "yields-to-terminal";
    // "=" needs Shift on German keyboards; their own "+" key works (#9410).
    // A Mac keyboard's top row needs fn for F-keys (#9411).
    const notes = [
      inTerminals ? "in terminals" : plusKeyNote(binding.action),
      fnKeyNote(binding.action),
    ];
    return [{ binding, text, note: notes.filter(Boolean).join(", ") || null, inTerminals }];
  });
}

/** The row of `binding` and its second keys. */
function rowOf(binding: KeyBinding, all: readonly KeyBinding[]): ShortcutListRow {
  const members = [binding, ...all.filter((b) => b.sameActionAs === binding.action)];
  return {
    action: binding.action,
    binding,
    members,
    name: binding.displayLabel ?? binding.label,
    scopeHint: SHORTCUT_SCOPE_HINTS[rowScope(members)],
    keys: rowKeys(members),
    changed: members.some((b) => isActionCustomized(b.action)),
  };
}

/**
 * The shortcut list (#9774): the groups in the one order, each with its rows.
 * One row per user-facing action: a binding that is a second key for another
 * action is listed on that action's row. A row shows when its action or one
 * of its second keys matches the search (and `include`). Empty groups and the
 * groups of gated features are left out. Read at call time, so an override
 * just made shows at once.
 */
export function shortcutListModel(
  bindings: readonly KeyBinding[],
  { query = "", experimental = false, include = () => true }: ShortcutListOptions = {}
): ShortcutListGroup[] {
  const shown = (b: KeyBinding) => include(b) && shortcutMatches(b, query);
  const rows = bindings
    .filter((b) => b.sameActionAs === undefined)
    .map((b) => rowOf(b, bindings))
    .filter((row) => row.members.some(shown));
  return SHORTCUT_CATEGORY_ORDER.filter((category) =>
    isShortcutCategoryVisible(category, experimental)
  )
    .map((category) => ({
      category,
      label: SHORTCUT_CATEGORY_LABELS[category],
      rows: rows.filter((r) => r.binding.category === category),
    }))
    .filter((g) => g.rows.length > 0);
}

/** An automation whose hotkey starts it (#9776), as the shortcut lists show it. */
export interface AutomationShortcutRow {
  automationId: string;
  /** The automation's name. */
  name: string;
  /** Its hotkeys as stored, for a list that writes another platform's words. */
  bindings: string[];
  /** Its hotkeys on this platform, as every key is shown. */
  keys: string[];
}

/** The last group of the overlay and the cheat sheet: the automations' hotkeys (#9776). */
export interface AutomationShortcutGroup {
  label: string;
  rows: AutomationShortcutRow[];
}

/** Options of {@link automationShortcutGroup}. */
export interface AutomationShortcutOptions {
  /** The shortcut search; empty lists every row. */
  query?: string;
  /** The platform whose words the keys are in; the running one by default. */
  mac?: boolean;
}

/**
 * The automations' hotkeys as one read-only group after the app's shortcuts
 * (#9776): each automation with a hotkey that starts it now (its triggers on),
 * by name, its keys in the words every key is shown in. Found by its name, by
 * "automation" and by its keys however they are written, as the other rows
 * are. `null` when no automation has one, or none matches.
 */
export function automationShortcutGroup(
  automations: readonly Automation[],
  { query = "", mac }: AutomationShortcutOptions = {}
): AutomationShortcutGroup | null {
  const rows = automations
    .map((a): AutomationShortcutRow => {
      const bindings = triggersArmed(a) ? hotkeyBindings(a.triggers ?? []) : [];
      return {
        automationId: a.id,
        name: a.name,
        bindings,
        keys: bindings.map((b) => formatHotkeyForDisplay(b, mac)),
      };
    })
    .filter((row) => row.bindings.length > 0)
    .filter((row) =>
      shortcutMatchesQuery([row.name, "automation", AUTOMATIONS_GROUP_LABEL], row.keys, query)
    )
    .sort((a, b) => compareNames(a.name, b.name));
  return rows.length > 0 ? { label: AUTOMATIONS_GROUP_LABEL, rows } : null;
}
