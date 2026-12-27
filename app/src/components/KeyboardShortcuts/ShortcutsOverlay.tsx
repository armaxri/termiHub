import { Fragment, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { Modal, Button, SearchInput, EmptyState, Shortcut } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useExperimentalFeatures } from "@/hooks/useExperimentalFeatures";
import { isShortcutCategoryVisible } from "@/utils/experimentalTypes";
import { ShortcutCategory, ShortcutScope, KeyBinding } from "@/types/keybindings";
import {
  getDefaultBindings,
  formatActionBindings,
  findKeybindingCollisions,
  plusKeyNote,
  fnKeyNote,
} from "@/services/keybindings";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { LocalKeysRows, matchingLocalKeyRows } from "./LocalKeysRows";
import { bindingMatchesQuery } from "./shortcutSearch";
import { UnsetShortcut } from "./UnsetShortcut";
import {
  KeybindingCollisionNote,
  rowCollisionOf,
} from "@/components/Settings/KeybindingCollisionNote";
import "./ShortcutsOverlay.css";
import { noResultsLabel, searchPlaceholder } from "@/utils/searchHighlight";

/**
 * Where an action works, in plain words (#6478). A row that works everywhere
 * says nothing: the hint is there for the actions that are limited (#6905).
 */
const SCOPE_HINTS: Record<ShortcutScope, string | null> = {
  global: null,
  terminal: "Terminal tabs",
  "editor-delegated": "Except in text fields and editors",
  "yields-to-terminal": "Not inside a terminal",
  "remote-desktop": "Focused remote desktop",
  "file-browser": "Focused file browser",
  editor: "Focused file editor",
};

const CATEGORY_LABELS: Record<ShortcutCategory, string> = {
  general: "General",
  clipboard: "Clipboard",
  terminal: "Terminal",
  navigation: "Navigation / Split",
  "tab-groups": "Tab groups",
  editor: "File editor",
  "remote-desktop": "Remote desktop",
};

const CATEGORY_ORDER: ShortcutCategory[] = [
  "general",
  "clipboard",
  "terminal",
  "navigation",
  "tab-groups",
  "editor",
  "remote-desktop",
];

interface ShortcutsOverlayProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** One user-facing action: its own binding and the second keys it shares (#6478). */
interface ShortcutRow {
  binding: KeyBinding;
  companions: KeyBinding[];
}

/** A key the row lists, and where it works when the row has keys for both places. */
interface RowKey {
  action: string;
  text: string;
  note: string | null;
}

/**
 * The keys of a row on the running platform: the user override when one exists,
 * else the platform default (#4711), alternates included ("Cmd+P / Cmd+Shift+P",
 * #5084). When one key yields to a focused terminal and another works there too
 * (F1 and Ctrl+F1), the second says "in terminals" (#6478). Unbound keys are left
 * out; a row with none says "Not set". A plain "=" key also names the "+" key
 * of German and other layouts (#9410), and on macOS an F-key says it takes fn
 * on a laptop keyboard (#9411).
 */
function rowKeys({ binding, companions }: ShortcutRow): RowKey[] {
  const members = [binding, ...companions];
  const yields = members.some((b) => b.scope === "yields-to-terminal");
  const ordered = yields
    ? [
        ...members.filter((b) => b.scope === "yields-to-terminal"),
        ...members.filter((b) => b.scope !== "yields-to-terminal"),
      ]
    : members;
  return ordered.flatMap((b) => {
    const text = formatActionBindings(b.action);
    if (text === null) return [];
    const note = yields && members.length > 1 && b.scope !== "yields-to-terminal";
    // "=" needs Shift on German keyboards; their own "+" key works (#9410).
    // A Mac keyboard's top row needs fn for F-keys (#9411).
    const notes = [note ? "in terminals" : plusKeyNote(b.action), fnKeyNote(b.action)];
    return [{ action: b.action, text, note: notes.filter(Boolean).join(", ") || null }];
  });
}

/** Where a row works: everywhere when one of its keys does. */
function rowScope({ binding, companions }: ShortcutRow): ShortcutScope {
  const scopes = [binding, ...companions].map((b) => b.scope ?? "global");
  return scopes.includes("global") ? "global" : scopes[0];
}

/**
 * One row per user-facing action (#6478): a binding that is a second key for
 * another action is listed on that action's row. A row shows when its action or
 * one of its second keys matches the search.
 */
function shortcutRows(all: KeyBinding[], matching: KeyBinding[]): ShortcutRow[] {
  const shown = new Set(matching.map((b) => b.action));
  return all
    .filter((b) => b.sameActionAs === undefined)
    .map((binding) => ({
      binding,
      companions: all.filter((b) => b.sameActionAs === binding.action),
    }))
    .filter(
      ({ binding, companions }) =>
        shown.has(binding.action) || companions.some((b) => shown.has(b.action))
    );
}

/**
 * Read-only keyboard shortcuts overlay. The platform is known locally, so it
 * shows a single "Shortcut" column with the running platform's bindings
 * (#4711); the exported cheat sheet can still list every platform. After the
 * rebindable groups, "In lists and tabs" lists the fixed keys of focused
 * widgets (#6597).
 */
export function ShortcutsOverlay({ open, onOpenChange }: ShortcutsOverlayProps) {
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);

  const bindings = getDefaultBindings();
  // Remote Desktop shortcuts are listed only while VNC/RDP are ungated (#5365).
  const experimental = useExperimentalFeatures();
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  /**
   * Close the read-only overlay and deep-link to Settings → Keyboard, where the
   * shortcuts can actually be rebound. This is the single discoverable bridge
   * from the shortcuts cheat sheet to the editor. The search goes along, so the
   * table shows the rows the overlay showed (#9143); `action` lands on that
   * action's row instead, as "Change" on a shared-key note does.
   */
  const handleEditShortcuts = (action?: string) => {
    onOpenChange(false);
    openSettingsTab(
      action === undefined
        ? { category: "keyboard", shortcutSearch: query.trim() }
        : { category: "keyboard", shortcutSearch: "", shortcutAction: action }
    );
  };

  /** Empty the search and put the cursor back in it, to type another (#6905). */
  const handleClearSearch = () => {
    setQuery("");
    searchRef.current?.focus();
  };

  // Keys two actions share (#8917), marked on both rows as in Settings (#8910).
  const collisions = findKeybindingCollisions();

  const rows = shortcutRows(
    bindings,
    // Read at render, so an override made while the overlay is open is
    // searched too; the same matcher as Settings ▸ Keyboard (#6905, #9143).
    bindings.filter((b) => bindingMatchesQuery(b, query))
  );
  const groupedRows = CATEGORY_ORDER.map((cat) => ({
    category: cat,
    label: CATEGORY_LABELS[cat],
    rows: rows.filter((r) => r.binding.category === cat),
  })).filter((g) => g.rows.length > 0 && isShortcutCategoryVisible(g.category, experimental));

  /**
   * "Show" on a shared-key note (#8917): scroll to the other action's row,
   * emptying a search that hides it. A second key is listed on its action's row.
   */
  const handleShowCollision = (other: KeyBinding) => {
    const rowAction = other.sameActionAs ?? other.action;
    const hidden = !rows.some((r) => r.binding.action === rowAction);
    if (hidden) setQuery("");
    requestAnimationFrame(() => {
      document
        .querySelector(`[data-testid="shortcut-row-${rowAction}"]`)
        ?.scrollIntoView?.({ block: "center" });
    });
  };

  const localRows = matchingLocalKeyRows(query);
  const nothingMatches = groupedRows.length === 0 && localRows.length === 0;

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Keyboard shortcuts"
      size="lg"
      anchor="top"
      data-testid="shortcuts-overlay"
      footer={
        <Button
          variant="secondary"
          size="sm"
          icon={<Pencil size={ICON_SIZE.sm} />}
          onClick={() => handleEditShortcuts()}
          data-testid="shortcuts-overlay-edit"
        >
          Edit shortcuts…
        </Button>
      }
    >
      <div className="shortcuts-overlay__search">
        <SearchInput
          ref={searchRef}
          placeholder={searchPlaceholder("shortcuts")}
          aria-label={searchPlaceholder("shortcuts")}
          value={query}
          onValueChange={setQuery}
          data-testid="shortcuts-overlay-search"
          clearLabel="Clear shortcut search"
          autoFocus
        />
      </div>

      <table className="shortcuts-overlay__table">
        <thead>
          <tr>
            <th>Action</th>
            <th>Shortcut</th>
          </tr>
        </thead>
        <tbody>
          {groupedRows.map((group) => (
            <Fragment key={group.category}>
              <tr className="shortcuts-overlay__group-row">
                <td colSpan={2} className="ui-section-label shortcuts-overlay__group-label">
                  {group.label}
                </td>
              </tr>
              {group.rows.map((row) => {
                const { binding } = row;
                const keys = rowKeys(row);
                const scopeHint = SCOPE_HINTS[rowScope(row)];
                const shared = [binding, ...row.companions].flatMap((member) => {
                  const collision = rowCollisionOf(collisions, bindings, member.action);
                  return collision ? [{ member, collision }] : [];
                });
                return (
                  <Fragment key={binding.action}>
                    <tr data-testid={`shortcut-row-${binding.action}`}>
                      <td className="shortcuts-overlay__action">
                        {binding.displayLabel ?? binding.label}
                        {scopeHint && <span className="shortcuts-overlay__scope">{scopeHint}</span>}
                      </td>
                      <td className="shortcuts-overlay__binding">
                        {keys.length === 0 ? (
                          // Plain text, not a key cap: no key is called "Not set" (#6478).
                          <UnsetShortcut data-testid={`shortcut-unset-${binding.action}`} />
                        ) : (
                          keys.map((key) => (
                            <span
                              key={key.action}
                              className="shortcuts-overlay__key"
                              data-testid={`shortcut-key-${key.action}`}
                            >
                              <Shortcut keys={key.text} />
                              {key.note && (
                                <span className="shortcuts-overlay__key-note"> {key.note}</span>
                              )}
                            </span>
                          ))
                        )}
                      </td>
                    </tr>
                    {shared.map(({ member, collision }) => (
                      <KeybindingCollisionNote
                        key={`collision-${member.action}`}
                        binding={member}
                        collision={collision}
                        colSpan={2}
                        onShow={() => handleShowCollision(collision.others[0])}
                        onChange={() => handleEditShortcuts(member.action)}
                      />
                    ))}
                  </Fragment>
                );
              })}
            </Fragment>
          ))}
          <LocalKeysRows rows={localRows} />
          {nothingMatches && (
            <tr data-testid="shortcuts-overlay-empty">
              <td colSpan={2}>
                <EmptyState
                  announce
                  title={noResultsLabel("shortcuts", query)}
                  action={
                    <Button
                      variant="link"
                      size="sm"
                      onClick={handleClearSearch}
                      data-testid="shortcuts-overlay-clear-search"
                    >
                      Clear search
                    </Button>
                  }
                />
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </Modal>
  );
}
