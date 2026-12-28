import { Fragment, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { Modal, Button, SearchInput, Shortcut } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useExperimentalFeatures } from "@/hooks/useExperimentalFeatures";
import { KeyBinding } from "@/types/keybindings";
import { getDefaultBindings, findKeybindingCollisions } from "@/services/keybindings";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { LocalKeysRows, matchingLocalKeyRows } from "./LocalKeysRows";
import {
  automationShortcutGroup,
  isShortcutSet,
  shortcutListModel,
  unsetShortcutCount,
} from "./shortcutListModel";
import { useAutomationEditor } from "@/components/AutomationEditor/automationEditorStore";
import { ShortcutRowLabel } from "./ShortcutRowLabel";
import { ShortcutsEmptyState } from "./ShortcutsEmptyState";
import { ShortcutGroup, ShortcutTable } from "./ShortcutTable";
import { UnsetShortcut } from "./UnsetShortcut";
import { SET_UNSET_SHORTCUT_TEXT, unsetShortcutsSentence } from "./unsetShortcutText";
import {
  KeybindingCollisionNote,
  rowCollisionOf,
} from "@/components/Settings/KeybindingCollisionNote";
import "./ShortcutsOverlay.css";
import { searchPlaceholder } from "@/utils/searchHighlight";

/** The overlay's columns: read-only, so no actions column. */
const OVERLAY_COLUMNS = [{ label: "Action" }, { label: "Shortcut" }] as const;

interface ShortcutsOverlayProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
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
  const automations = useAppStore((s) => s.automations);
  const openAutomationEditor = useAutomationEditor((s) => s.open);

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

  /**
   * The unset line's link (#9775): Settings ▸ Keyboard with only the rows
   * that have no key, the search going along as on "Edit shortcuts…".
   */
  const handleSetUnset = () => {
    onOpenChange(false);
    openSettingsTab({
      category: "keyboard",
      shortcutSearch: query.trim(),
      shortcutUnsetOnly: true,
    });
  };

  /** Empty the search and put the cursor back in it, to type another (#6905). */
  const handleClearSearch = () => {
    setQuery("");
    searchRef.current?.focus();
  };

  // Keys two actions share (#8917), marked on both rows as in Settings (#8910).
  const collisions = findKeybindingCollisions();

  // The one shortcut list (#9774), read at render, so an override made while
  // the overlay is open shows and is searched too; the same rows, names and
  // search as Settings ▸ Keyboard and the cheat sheet (#6905, #9143). It
  // answers "which keys exist": with no search, only actions with a key show;
  // a name search finds an unset one too, as "Not set" (#9775).
  const groupedRows = shortcutListModel(bindings, {
    query,
    experimental,
    include: query.trim() ? undefined : isShortcutSet,
  });
  const unsetCount = unsetShortcutCount(bindings, { experimental });
  const rows = groupedRows.flatMap((g) => g.rows);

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
  // The automations' hotkeys, last and read-only (#9776).
  const automationGroup = automationShortcutGroup(automations, { query });
  const nothingMatches =
    groupedRows.length === 0 && localRows.length === 0 && automationGroup === null;

  /** "Change" on an automation's row: its editor, where its hotkey is set (#9776). */
  const handleChangeAutomation = (automationId: string) => {
    const automation = automations.find((a) => a.id === automationId);
    if (!automation) return;
    onOpenChange(false);
    openAutomationEditor(automation, false, { triggers: true });
  };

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

      <ShortcutTable columns={OVERLAY_COLUMNS} className="shortcuts-overlay__table">
        {groupedRows.map((group) => (
          <ShortcutGroup key={group.category} label={group.label} colSpan={OVERLAY_COLUMNS.length}>
            {group.rows.map((row) => {
              const { binding, keys } = row;
              const shared = row.members.flatMap((member) => {
                const collision = rowCollisionOf(collisions, bindings, member.action);
                return collision ? [{ member, collision }] : [];
              });
              return (
                <Fragment key={binding.action}>
                  <tr data-testid={`shortcut-row-${binding.action}`}>
                    <td className="shortcuts-overlay__action">
                      <ShortcutRowLabel
                        name={row.name}
                        changed={row.changed}
                        scopeHint={row.scopeHint}
                        changedTestId={`shortcut-changed-${binding.action}`}
                        scopeTestId={`shortcut-scope-${binding.action}`}
                      />
                    </td>
                    <td className="shortcuts-overlay__binding">
                      {keys.length === 0 ? (
                        // Plain text, not a key cap: no key is called "Not set" (#6478).
                        <UnsetShortcut data-testid={`shortcut-unset-${binding.action}`} />
                      ) : (
                        keys.map((key) => (
                          <span
                            key={key.binding.action}
                            className="shortcuts-overlay__key"
                            data-testid={`shortcut-key-${key.binding.action}`}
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
                      colSpan={OVERLAY_COLUMNS.length}
                      onShow={() => handleShowCollision(collision.others[0])}
                      onChange={() => handleEditShortcuts(member.action)}
                    />
                  ))}
                </Fragment>
              );
            })}
          </ShortcutGroup>
        ))}
        <LocalKeysRows rows={localRows} colSpan={OVERLAY_COLUMNS.length} />
        {automationGroup && (
          <ShortcutGroup
            label={automationGroup.label}
            colSpan={OVERLAY_COLUMNS.length}
            rowTestId="shortcuts-overlay-automations"
          >
            {automationGroup.rows.map((row) => (
              <tr
                key={row.automationId}
                data-testid={`shortcut-automation-row-${row.automationId}`}
              >
                <td className="shortcuts-overlay__action">{row.name}</td>
                <td className="shortcuts-overlay__binding">
                  {row.keys.map((text, i) => (
                    <span
                      key={i}
                      className="shortcuts-overlay__key"
                      data-testid={`shortcut-automation-key-${row.automationId}`}
                    >
                      <Shortcut keys={text} />
                    </span>
                  ))}
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => handleChangeAutomation(row.automationId)}
                    aria-label={`Change the hotkey of ${row.name}`}
                    data-testid={`shortcut-automation-change-${row.automationId}`}
                  >
                    Change
                  </Button>
                </td>
              </tr>
            ))}
          </ShortcutGroup>
        )}
        {nothingMatches && (
          <tbody>
            <tr data-testid="shortcuts-overlay-empty">
              <td colSpan={OVERLAY_COLUMNS.length}>
                <ShortcutsEmptyState
                  query={query}
                  onClearSearch={handleClearSearch}
                  clearTestId="shortcuts-overlay-clear-search"
                />
              </td>
            </tr>
          </tbody>
        )}
      </ShortcutTable>
      {unsetCount > 0 && (
        <p className="shortcuts-overlay__unset-note" data-testid="shortcuts-overlay-unset-note">
          {unsetShortcutsSentence(unsetCount)}{" "}
          <Button
            variant="link"
            size="sm"
            onClick={handleSetUnset}
            data-testid="shortcuts-overlay-unset-link"
          >
            {SET_UNSET_SHORTCUT_TEXT}
          </Button>
        </p>
      )}
    </Modal>
  );
}
