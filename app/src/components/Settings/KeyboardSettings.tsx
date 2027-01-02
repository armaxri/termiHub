import { useState, useCallback, useEffect, useId, useRef } from "react";
import { Download } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { KeyCombo, KeyBinding } from "@/types/keybindings";
import {
  getDefaultBindings,
  formatBindingForDisplay,
  formatActionBindings,
  setOverride,
  checkConflict,
  checkResetConflict,
  findKeybindingCollisions,
  actionStaysWithShell,
  staysWithShell,
  withShiftForTerminal,
  getOverrides,
  unbindAction,
  isValidModifierOnlyCombo,
  isActionCustomized,
  releaseBindingFrom,
  onOverridesReplaced,
} from "@/services/keybindings";
import {
  modifierOnlyRecordingInstructions,
  modifierOnlyRejectionText,
} from "./modifierOnlyRecorder";
import {
  deadKeyRejectionText,
  shellKeepsShortcutText,
  terminalKeyRejectionText,
} from "./keybindingRecorder";
import {
  actionKeyRefusal,
  findShortcutOwner,
  noModifierRejectionText,
  shortcutTakenText,
  type ShortcutOwner,
} from "./shortcutKeyRules";
import { releaseAutomationHotkey, restoreAutomation } from "./releaseAutomationHotkey";
import { useStickyHeadPadding } from "@/components/ui/useStickyHeadPadding";
import { useAutomationEditor } from "@/components/AutomationEditor/automationEditorStore";
import type { Automation } from "@/types/generated/Automation";
import { KeybindingRow, type RecordRejection } from "./KeybindingRow";
import type { RowNotice } from "./KeybindingNoticeRow";
import { rowCollisionOf } from "./KeybindingCollisionNote";
import { exportCheatSheet } from "@/utils/cheatSheetPdf";
import { Badge, Button, Checkbox, Chip, Field, SearchInput } from "@/components/ui";
import { hasVisibleKeyboardField, KeyboardBehaviourFields } from "./KeyboardBehaviourFields";
import { showUndoToast } from "@/utils/undoableDelete";
import { restoreKeybindings } from "./restoreKeybindings";
import { pairKeyNote } from "./keybindingPairs";
import { ShortcutFileTransferField } from "./ShortcutFileTransferField";
import { useKeybindingFileTransfer } from "./useKeybindingFileTransfer";
import { useExperimentalFeatures } from "@/hooks/useExperimentalFeatures";
import { isShortcutCategoryVisible } from "@/utils/experimentalTypes";
import "./KeyboardSettings.css";
import { revealFirstShortcut } from "./revealFirstShortcut";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import {
  bindingScopeHint,
  isShortcutSet,
  shortcutListModel,
} from "@/components/KeyboardShortcuts/shortcutListModel";
import { ShortcutGroup, ShortcutTable } from "@/components/KeyboardShortcuts/ShortcutTable";
import { ShortcutsEmptyState } from "@/components/KeyboardShortcuts/ShortcutsEmptyState";
import { UNSET_SHORTCUT_TEXT } from "@/components/KeyboardShortcuts/unsetShortcutText";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { searchPlaceholder } from "@/utils/searchHighlight";
import { flashSettingsAnchor, settingAnchor, settingAnchorProps } from "./settingsAnchors";
import { useSettingsSave } from "./settingsSave";
import { useSettingsSaveScope } from "./settingsSavedAck";

/** The setting this page saves, named in a failed save's toast (#9431). */
const SHORTCUTS_SETTING = "Keyboard shortcuts";
/** The table's columns (#9787); the last one holds each row's Clear and Reset. */
const SETTINGS_COLUMNS = [
  { label: "Action" },
  { label: "Binding" },
  { label: "", srLabel: "Actions" },
] as const;
/**
 * Spoken instructions while a binding is being recorded. Tab and Shift+Tab on
 * their own are reserved for focus navigation (pressing them leaves recording,
 * so record mode is never a keyboard trap); combined with Ctrl/Alt/Cmd they are
 * recorded like any other key.
 */
const RECORDING_INSTRUCTIONS =
  "Press the new key combination. Escape cancels, Backspace clears, Tab leaves.";

/**
 * The notice for a shortcut another action holds (#5842): what it is used by
 * and the Reassign / cancel choice. A reset (#8910) says it is the default.
 */
function takenNoticeText(
  binding: KeyBinding,
  combo: KeyCombo | KeyCombo[],
  owner: Pick<ShortcutOwner, "kind" | "label">,
  reset: boolean
): string {
  return (
    `${shortcutTakenText(combo, owner, reset)} ` +
    `Reassign it to ${binding.label} (${owner.label} loses it), or cancel to keep both ` +
    `shortcuts unchanged.`
  );
}

/** Why a recorded key cannot be `binding`'s shortcut (#4773, #9142), or `null`. */
function refusalText(binding: KeyBinding, combo: KeyCombo | KeyCombo[]): string | null {
  switch (actionKeyRefusal(binding.action, combo)) {
    case "plain-function-key":
      return terminalKeyRejectionText(binding.label, combo);
    case "no-modifier":
      return noModifierRejectionText(binding.label, combo);
    default:
      return null;
  }
}

/** Human-readable effective binding of `action` ("not set" when it has none). */
function describeEffective(action: string): string {
  return formatActionBindings(action) ?? UNSET_SHORTCUT_TEXT.toLowerCase();
}

/** Test id of the Undo toast after a row's "Reset to default" (#9141). */
export const KEYBINDING_RESET_TOAST_TEST_ID = "keybinding-reset-toast";

interface KeyboardSettingsProps {
  visibleFields?: Set<string>;
  /**
   * A shortcut search to fill in, e.g. from a Settings search result (#7139);
   * applied once, then reported through {@link onRequestedQueryApplied}.
   */
  requestedQuery?: string | null;
  /**
   * An action to land on, e.g. from a Settings search result (#8913): the
   * whole table shows and the action's row is scrolled to, focused and
   * highlighted. Applied together with {@link requestedQuery}.
   */
  requestedAction?: string | null;
  /**
   * Turn on "Changed only", e.g. from the restored-shortcuts notice (#8988).
   * Applied together with {@link requestedQuery}.
   */
  requestedChangedOnly?: boolean;
  /**
   * Turn on "Not set", e.g. from the shortcuts overlay's line about the
   * actions with no key (#9775). Applied together with {@link requestedQuery}.
   */
  requestedUnsetOnly?: boolean;
  /** Called once {@link requestedQuery} is in the search box. */
  onRequestedQueryApplied?: () => void;
}

export function KeyboardSettings({
  visibleFields,
  requestedQuery = null,
  requestedAction = null,
  requestedChangedOnly = false,
  requestedUnsetOnly = false,
  onRequestedQueryApplied,
}: KeyboardSettingsProps) {
  const [recordingAction, setRecordingAction] = useState<string | null>(null);
  // A refused or conflicting recording, shown under the recorded row (#5842).
  const [notice, setNotice] = useState<(RowNotice & { action: string }) | null>(null);
  // Text of the polite live region that tells screen-reader users what a
  // rebinding did: recording started, binding set, or cancelled. A change that
  // shows an Undo toast (clear, reset, reassign) leaves it empty (#9025).
  const [announcement, setAnnouncement] = useState("");
  // The overlay shows only this platform (#4711); the exported cheat sheet can
  // still list every platform for sharing.
  const [cheatSheetAllPlatforms, setCheatSheetAllPlatforms] = useState(false);
  const saveSettings = useSettingsSave();
  const saveScope = useSettingsSaveScope();
  // Automation hotkeys count as taken keys too (#9142).
  const automations = useAppStore((s) => s.automations);
  // A focused terminal keeps the shell's keys while this is on (#8909).
  const passthroughEnabled = useProjectedSettings().terminalKeyPassthrough !== false;

  // Force re-render when overrides change
  const [, forceRender] = useState(0);
  // A settings reset clears every override from outside this view (#7138).
  useEffect(() => onOverridesReplaced(() => forceRender((n) => n + 1)), []);

  const bindings = getDefaultBindings();
  // Remote Desktop shortcuts are listed only while VNC/RDP are ungated (#5365).
  const experimental = useExperimentalFeatures();
  const [query, setQuery] = useState("");
  const searchId = useId();
  // "Changed only" lists just the shortcuts the user changed (#8913, #8985).
  const [changedOnly, setChangedOnly] = useState(false);
  // "Not set" lists just the shortcuts with no key (#9775); with "Changed
  // only" too, the ones the user cleared.
  const [unsetOnly, setUnsetOnly] = useState(false);
  // The one shortcut list (#9774): the overlay's groups, rows and search.
  // Not memoized: a rebinding changes which rows are changed (forceRender).
  const groups = shortcutListModel(bindings, {
    query,
    experimental,
    include: (binding) =>
      (!changedOnly || isActionCustomized(binding.action)) &&
      (!unsetOnly || !isShortcutSet(binding)),
  });
  const visibleBindings = bindings.filter((b) =>
    isShortcutCategoryVisible(b.category, experimental)
  );
  const changedCount = visibleBindings.filter((b) => isActionCustomized(b.action)).length;
  const unsetCount = visibleBindings.filter((b) => !isShortcutSet(b)).length;
  // The row to bring into view and focus once it is rendered (#8406).
  const [focusAction, setFocusAction] = useState<string | null>(null);
  useEffect(() => {
    if (
      requestedQuery === null &&
      requestedAction === null &&
      !requestedChangedOnly &&
      !requestedUnsetOnly
    ) {
      return;
    }
    setQuery(requestedQuery ?? "");
    if (requestedAction !== null) {
      setChangedOnly(false);
      setUnsetOnly(false);
      setFocusAction(requestedAction);
    } else {
      if (requestedChangedOnly) setChangedOnly(true);
      if (requestedUnsetOnly) setUnsetOnly(true);
    }
    onRequestedQueryApplied?.();
  }, [
    requestedQuery,
    requestedAction,
    requestedChangedOnly,
    requestedUnsetOnly,
    onRequestedQueryApplied,
  ]);

  const persistOverrides = useCallback(() => {
    const overrideEntries = getOverrides();
    saveSettings(
      (s) => ({
        ...s,
        keybindingOverrides: overrideEntries.length > 0 ? overrideEntries : undefined,
      }),
      { setting: SHORTCUTS_SETTING }
    );
    forceRender((n) => n + 1);
  }, [saveSettings]);

  // JSON export/import of the custom bindings, shared with Settings ▸ Import &
  // migration (#8914). The import opens its preview first (#8911).
  const rerender = useCallback(() => forceRender((n) => n + 1), []);
  const shortcutFiles = useKeybindingFileTransfer(rerender);

  /** Show `text` under `binding`'s row; the role="alert" line announces it assertively. */
  const showNotice = useCallback((binding: KeyBinding, notice: RowNotice) => {
    setRecordingAction(null);
    // Clear the polite region so the two do not talk over each other.
    setAnnouncement("");
    setNotice({ action: binding.action, ...notice });
  }, []);

  /**
   * A row's "Reset to default". Returns whether the row went back to its
   * default (its reset button then unmounts); a conflict asks first instead.
   */
  const handleResetOne = useCallback(
    (binding: KeyBinding): boolean => {
      // The default may be another action's by now (#8910): ask, as a recording does.
      const conflict = checkResetConflict(binding.action);
      if (conflict) {
        const other = bindings.find((b) => b.action === conflict.other);
        const owner = { kind: "action" as const, label: other?.label ?? conflict.other };
        const text = takenNoticeText(binding, conflict.combo, owner, true);
        showNotice(binding, {
          text,
          conflict: other ? { combo: conflict.combo, other, reset: true } : undefined,
        });
        return false;
      }
      // Reset to default sits next to Clear and is as easy to hit by mistake,
      // so it offers the same Undo as every other Settings reset (#9141).
      const snapshot = getOverrides();
      setOverride(binding.action, null);
      persistOverrides();
      setNotice(null);
      // The Undo toast is itself a live region; announcing too would say it
      // twice (#9025). Clear the polite region so stale text is not repeated.
      setAnnouncement("");
      showUndoToast(`${binding.label} shortcut reset to ${describeEffective(binding.action)}`, {
        testId: KEYBINDING_RESET_TOAST_TEST_ID,
        onUndo: () => {
          restoreKeybindings(snapshot);
          forceRender((n) => n + 1);
        },
      });
      return true;
    },
    [persistOverrides, bindings, showNotice]
  );

  // Clearing is one click (or Backspace while recording), so it confirms with a
  // toast that can undo it (#5561, #5842).
  const clearWithUndo = useCallback(
    (binding: KeyBinding) => {
      const snapshot = getOverrides();
      unbindAction(binding.action);
      persistOverrides();
      setNotice(null);
      // The Undo toast is itself a live region; announcing too would say it
      // twice (#9025, #9173). Clear the polite region so stale text is not repeated.
      setAnnouncement("");
      showUndoToast(`Shortcut for ${binding.label} cleared`, {
        testId: "keybinding-unbind-toast",
        onUndo: () => {
          restoreKeybindings(snapshot);
          forceRender((n) => n + 1);
        },
      });
    },
    [persistOverrides]
  );

  const handleStartRecording = useCallback((binding: KeyBinding) => {
    setRecordingAction(binding.action);
    setNotice(null);
    const instructions = binding.modifierOnly
      ? modifierOnlyRecordingInstructions()
      : RECORDING_INSTRUCTIONS;
    setAnnouncement(`Recording shortcut for ${binding.label}. ${instructions}`);
  }, []);

  /** A recording was unusable: keep the old binding and say why. */
  const handleRecordRejected = useCallback(
    (binding: KeyBinding, reason: RecordRejection) => {
      const text =
        reason === "dead-key"
          ? deadKeyRejectionText(binding.label)
          : `${modifierOnlyRejectionText(reason)} ${binding.label} shortcut unchanged.`;
      showNotice(binding, { text });
    },
    [showNotice]
  );

  const handleCancelRecording = useCallback((binding: KeyBinding) => {
    setRecordingAction(null);
    setNotice(null);
    setAnnouncement(`Recording canceled. ${binding.label} shortcut unchanged.`);
  }, []);

  const handleRecordComplete = useCallback(
    (binding: KeyBinding, combo: KeyCombo | KeyCombo[] | null) => {
      const { action } = binding;
      setRecordingAction(null);
      setNotice(null);

      // Defense in depth: a modifier-only action never accepts an unusable chord
      // (the service would also drop it), so a rebind cannot trap the user.
      if (binding.modifierOnly && !isValidModifierOnlyCombo(combo)) {
        handleRecordRejected(binding, combo === null ? "cannot-clear" : "too-few-modifiers");
        return;
      }

      if (combo === null) {
        clearWithUndo(binding);
        return;
      }

      // Plain function keys stay with terminal programs (#4773); a key
      // without Ctrl, Alt or Cmd would fire while typing (#9142).
      const refused = refusalText(binding, combo);
      if (refused) {
        showNotice(binding, { text: refused });
        return;
      }

      // Taken by another action or an automation's hotkey (#9142).
      const owner = findShortcutOwner(combo, { action, automations });
      if (owner) {
        const text = takenNoticeText(binding, combo, owner, false);
        const other =
          owner.kind === "action" ? bindings.find((b) => b.action === owner.action) : undefined;
        const automation = owner.kind === "automation" ? owner.automation : undefined;
        showNotice(binding, {
          text,
          conflict: other || automation ? { combo, other, automation } : undefined,
        });
        return;
      }

      setOverride(action, combo);
      persistOverrides();

      // The terminal keeps the shell's keys (#8909): the shortcut is set, but
      // say that it never fires there and offer the Shift variant when free.
      if (passthroughEnabled && staysWithShell(action, combo)) {
        const shifted = withShiftForTerminal(combo);
        const free = !staysWithShell(action, shifted) && checkConflict(shifted, action) === null;
        showNotice(binding, {
          text: shellKeepsShortcutText(combo),
          shell: { alternative: free ? shifted : null },
        });
        return;
      }

      setAnnouncement(`${binding.label} shortcut set to ${formatBindingForDisplay(combo)}.`);
    },
    [
      persistOverrides,
      bindings,
      handleRecordRejected,
      clearWithUndo,
      showNotice,
      passthroughEnabled,
      automations,
    ]
  );

  /** "Use Ctrl+Shift+R": take the Shift variant the shell leaves alone (#8909). */
  const handleUseAlternative = useCallback(
    (binding: KeyBinding, combo: KeyCombo | KeyCombo[]) => {
      setOverride(binding.action, combo);
      persistOverrides();
      setNotice(null);
      setAnnouncement(`${binding.label} shortcut set to ${formatBindingForDisplay(combo)}.`);
    },
    [persistOverrides]
  );

  // Focus the row once it is rendered, with the brief highlight every
  // Settings jump uses (#8736, #8913).
  useEffect(() => {
    if (focusAction === null) return;
    const button = document.querySelector<HTMLElement>(
      `[data-testid="keybinding-binding-${focusAction}"]`
    );
    if (!button) return;
    button.scrollIntoView?.({ block: "center" });
    button.focus();
    const row = button.closest("tr");
    if (row) flashSettingsAnchor(row);
    setFocusAction(null);
  }, [focusAction, query, changedOnly, unsetOnly]);

  // The pinned search bar and the table under it (#9778).
  const [searchBar, setSearchBar] = useState<HTMLDivElement | null>(null);
  const groupsRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // Focus moving up the table stops below the pinned search (#10273).
  useStickyHeadPadding(searchBar);
  // A changed search brings its first match into view, the caret staying in
  // the field (#9778). A requested action scrolls to its own row instead.
  const revealedQuery = useRef(query);
  useEffect(() => {
    if (revealedQuery.current === query) return;
    revealedQuery.current = query;
    if (!query.trim() || focusAction !== null) return;
    revealFirstShortcut(groupsRef.current, searchBar);
  }, [query, focusAction, searchBar]);

  /**
   * "Show": go to the action that already has the shortcut (#8406), also when
   * the shortcut search hides its row. The notice stays, to come back to.
   */
  const handleShowConflict = useCallback(
    (other: KeyBinding) => {
      const shown = groups.some((g) =>
        g.rows.some((r) => r.members.some((b) => b.action === other.action))
      );
      if (!shown) {
        setQuery("");
        setChangedOnly(false);
        setUnsetOnly(false);
      }
      setFocusAction(other.action);
    },
    [groups]
  );

  /**
   * "Reassign": move the conflicting shortcut to `binding`, with an Undo
   * (#5842). After a Reset to default (#8910), `binding` gets its default back.
   */
  const handleReassign = useCallback(
    (binding: KeyBinding, combo: KeyCombo | KeyCombo[], other: KeyBinding, reset = false) => {
      const snapshot = getOverrides();
      const taken = () => {
        if (reset) return checkResetConflict(binding.action);
        const owner = checkConflict(combo, binding.action);
        return owner ? { combo, other: owner } : null;
      };
      // Release it from every action that holds it (normally just `other`);
      // bounded by the number of actions, so it always terminates.
      let owner = taken();
      for (let left = bindings.length; owner && left > 0; left--) {
        releaseBindingFrom(owner.other, owner.combo);
        owner = taken();
      }
      setOverride(binding.action, reset ? null : combo);
      persistOverrides();
      setNotice(null);
      const keys = formatBindingForDisplay(combo);
      // The Undo toast is itself a live region; announcing too would say it
      // twice (#9025, #9173). Clear the polite region so stale text is not repeated.
      setAnnouncement("");
      showUndoToast(`${keys} moved from ${other.label} to ${binding.label}`, {
        testId: "keybinding-reassign-toast",
        onUndo: () => {
          restoreKeybindings(snapshot);
          forceRender((n) => n + 1);
        },
      });
    },
    [persistOverrides, bindings]
  );

  /**
   * "Reassign" from an automation (#9142): clear its hotkey on these keys and
   * give them to `binding`, with an Undo that brings both back.
   */
  const handleReassignFromAutomation = useCallback(
    (binding: KeyBinding, combo: KeyCombo | KeyCombo[], automation: Automation) => {
      const snapshot = getOverrides();
      const keys = formatBindingForDisplay(combo);
      setNotice(null);
      void releaseAutomationHotkey(automation, combo).then((before) => {
        setOverride(binding.action, combo);
        persistOverrides();
        // The Undo toast is itself a live region; announcing too would say it
        // twice (#9025, #9173). Clear the polite region so stale text is not repeated.
        setAnnouncement("");
        showUndoToast(`${keys} moved from ${automation.name} to ${binding.label}`, {
          testId: "keybinding-reassign-toast",
          onUndo: () => {
            restoreKeybindings(snapshot);
            forceRender((n) => n + 1);
            void restoreAutomation(before);
          },
        });
      });
    },
    [persistOverrides]
  );

  /** "Show" an automation that holds the keys: open it in its editor (#9142). */
  const handleShowAutomation = useCallback((automation: Automation) => {
    useAutomationEditor.getState().open(automation, false);
  }, []);

  // A search that matches only the switches above the table shows just those.
  if (visibleFields && !visibleFields.has("keybindings")) {
    if (!hasVisibleKeyboardField(visibleFields)) return null;
    return (
      <div {...saveScope.scopeProps} className="settings-panel__category">
        <SettingsSectionHeading>
          Keyboard shortcuts
          {saveScope.mark}
        </SettingsSectionHeading>
        <KeyboardBehaviourFields visibleFields={visibleFields} />
      </div>
    );
  }

  // Keys two actions share however they came in (#8910), marked on both rows.
  const collisions = findKeybindingCollisions();

  /** Empty the table search and put the caret back in it (#9774). */
  const handleClearSearch = () => {
    setQuery("");
    searchRef.current?.focus();
  };

  return (
    <div {...saveScope.scopeProps} className="settings-panel__category">
      <SettingsSectionHeading>
        Keyboard shortcuts
        {saveScope.mark}
      </SettingsSectionHeading>

      <KeyboardBehaviourFields />

      {/* The page-wide actions sit above the 86 rows, not below them (#8913).
          Resetting the shortcuts is the page's own "Reset this page" (#8985). */}
      <div className="keyboard-settings__actions">
        <Button
          variant="secondary"
          size="sm"
          icon={<Download size={ICON_SIZE.sm} />}
          onClick={() =>
            void exportCheatSheet(cheatSheetAllPlatforms ? "all" : "current", {
              experimental,
              automations,
            })
          }
          data-testid="keyboard-settings-export-pdf"
        >
          Save HTML cheat sheet
        </Button>
        <Field
          label="All platforms"
          layout="checkbox"
          htmlFor="keyboard-settings-cheat-sheet-all-platforms"
        >
          <Checkbox
            id="keyboard-settings-cheat-sheet-all-platforms"
            checked={cheatSheetAllPlatforms}
            onCheckedChange={setCheatSheetAllPlatforms}
            data-testid="keyboard-settings-cheat-sheet-all-platforms"
          />
        </Field>
      </div>

      {/* The same row as Import & migration's (#9145): Import first, Export off
          with the reason while every shortcut uses its default. */}
      <ShortcutFileTransferField
        transfer={shortcutFiles}
        importTestId="keyboard-settings-import-json"
        exportTestId="keyboard-settings-export-json"
        emptyTestId="keyboard-settings-export-json-empty"
      />

      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        data-testid="keyboard-settings-announcement"
      >
        {announcement}
      </div>

      <p className="keyboard-settings__legend" data-testid="keyboard-settings-legend">
        Rows marked <Badge>Changed</Badge> are shortcuts you changed; every other row uses its
        default. Clear removes a shortcut, Reset to default brings back the built-in one.
      </p>

      {/* The table's own search sits right on the rows it filters and stays
          pinned while the table scrolls (#8538, #9778), so it never reads as a
          second copy of the Settings search over the page. */}
      <div
        ref={setSearchBar}
        className="keyboard-settings__search-bar"
        data-testid="keyboard-settings-search-bar"
      >
        <Field
          {...settingAnchorProps(settingAnchor("keybindings"))}
          label="Find a shortcut by name or key"
          htmlFor={searchId}
          className="keyboard-settings__search"
          labelTestId="keyboard-settings-search-label"
        >
          <div className="keyboard-settings__search-row">
            <SearchInput
              ref={searchRef}
              id={searchId}
              placeholder={searchPlaceholder("shortcuts")}
              value={query}
              onValueChange={setQuery}
              clearLabel="Clear shortcut search"
              data-testid="keyboard-settings-search"
            />
            <Chip
              label={`Changed only · ${changedCount}`}
              pressed={changedOnly}
              onPressedChange={setChangedOnly}
              data-testid="keyboard-settings-changed-only"
            />
            <Chip
              label={`${UNSET_SHORTCUT_TEXT} · ${unsetCount}`}
              pressed={unsetOnly}
              onPressedChange={setUnsetOnly}
              data-testid="keyboard-settings-unset-only"
            />
          </div>
        </Field>
      </div>

      <div
        ref={groupsRef}
        className="keyboard-settings__groups"
        data-testid="keyboard-settings-groups"
      >
        {groups.length === 0 && (
          <ShortcutsEmptyState
            query={query}
            onClearSearch={handleClearSearch}
            emptyTitle={
              changedOnly
                ? "No changed shortcuts"
                : unsetOnly
                  ? "Every shortcut has a key"
                  : undefined
            }
            emptyDescription={
              changedOnly && changedCount === 0 ? "Every shortcut uses its default." : undefined
            }
            data-testid="keyboard-settings-no-match"
            clearTestId="keyboard-settings-clear-search"
          />
        )}

        {/* One table with the overlay's group-header rows (#9787). */}
        {groups.length > 0 && (
          <ShortcutTable columns={SETTINGS_COLUMNS} className="keyboard-settings__table">
            {groups.map((group) => (
              <ShortcutGroup
                key={group.category}
                label={group.label}
                colSpan={SETTINGS_COLUMNS.length}
                labelTestId={`keyboard-settings-group-title-${group.category}`}
              >
                {/* One row per key, so each can be changed; a two-key action's
                    rows carry its one name and stay together (#6549, #9774). */}
                {group.rows.flatMap((row) =>
                  row.members.map((binding, i) => (
                    <KeybindingRow
                      key={binding.action}
                      binding={binding}
                      name={row.name}
                      scopeHint={bindingScopeHint(binding)}
                      pairNote={pairKeyNote(binding, bindings)}
                      joinsNext={i < row.members.length - 1}
                      isRecording={recordingAction === binding.action}
                      notice={notice?.action === binding.action ? notice : null}
                      collision={rowCollisionOf(collisions, bindings, binding.action)}
                      shellKeepsKey={passthroughEnabled && actionStaysWithShell(binding.action)}
                      onUseAlternative={(combo) => handleUseAlternative(binding, combo)}
                      onShowCollision={handleShowConflict}
                      onStartRecording={() => handleStartRecording(binding)}
                      onRecordComplete={(combo) => handleRecordComplete(binding, combo)}
                      onRecordRejected={(reason) => handleRecordRejected(binding, reason)}
                      onCancel={() => handleCancelRecording(binding)}
                      onReset={() => handleResetOne(binding)}
                      onUnbind={() => clearWithUndo(binding)}
                      onReassign={() => {
                        const conflict = notice?.conflict;
                        if (conflict?.other) {
                          handleReassign(binding, conflict.combo, conflict.other, conflict.reset);
                        } else if (conflict?.automation) {
                          handleReassignFromAutomation(
                            binding,
                            conflict.combo,
                            conflict.automation
                          );
                        }
                      }}
                      onShowConflict={
                        notice?.conflict
                          ? () => {
                              const conflict = notice.conflict;
                              if (conflict?.other) handleShowConflict(conflict.other);
                              else if (conflict?.automation)
                                handleShowAutomation(conflict.automation);
                            }
                          : undefined
                      }
                      onDismissNotice={() => setNotice(null)}
                    />
                  ))
                )}
              </ShortcutGroup>
            ))}
          </ShortcutTable>
        )}
      </div>

      {shortcutFiles.importDialog}
    </div>
  );
}
