import { useState, useCallback, useEffect, useId, useMemo } from "react";
import { RotateCcw, Download } from "lucide-react";
import { ExportIcon, ImportIcon } from "@/components/ui/transferIcons";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import {
  KeyCombo,
  KeyBinding,
  KeybindingOverrideEntry,
  ShortcutCategory,
} from "@/types/keybindings";
import {
  getDefaultBindings,
  getEffectiveCombo,
  formatBindingForDisplay,
  formatActionBindings,
  setOverride,
  setOverrides,
  clearOverrides,
  checkConflict,
  checkResetConflict,
  findKeybindingCollisions,
  actionStaysWithShell,
  staysWithShell,
  withShiftForTerminal,
  getOverrides,
  unbindAction,
  isUnboundCombo,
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
  takesKeyFromTerminalPrograms,
  terminalKeyRejectionText,
} from "./keybindingRecorder";
import { KeybindingRow, type RecordRejection } from "./KeybindingRow";
import type { RowNotice } from "./KeybindingNoticeRow";
import { rowCollisionOf } from "./KeybindingCollisionNote";
import {
  applyKeybindingImport,
  convertKeybindingEntries,
  countMetaEntries,
  currentKeybindingPlatform,
  importResultText,
  modifierConversionFor,
  parseKeybindingFile,
  planKeybindingImport,
  serializeKeybindings,
  type KeybindingImportPlan,
  type ModifierConversion,
} from "@/services/keybindingIo";
import { KeybindingImportPreview } from "./KeybindingImportPreview";
import { exportCheatSheet } from "@/utils/cheatSheetPdf";
import {
  Button,
  Checkbox,
  Chip,
  ConfirmDialog,
  EmptyState,
  Field,
  SearchInput,
} from "@/components/ui";
import { hasVisibleKeyboardField, KeyboardBehaviourFields } from "./KeyboardBehaviourFields";
import { showUndoToast } from "@/utils/undoableDelete";
import { customBindingCount, restoreKeybindings } from "./restoreKeybindings";
import { orderKeyPairs, pairKeyNote, settingsRowLabel } from "./keybindingPairs";
import { useJsonFileExport, useJsonFileImport } from "@/hooks/useJsonFile";
import type { ListFilterFields } from "@/hooks/useListFilter";
import { useExperimentalFeatures } from "@/hooks/useExperimentalFeatures";
import { isShortcutCategoryVisible } from "@/utils/experimentalTypes";
import "./KeyboardSettings.css";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { containsEveryWord, searchWords } from "./settingsRegistry";
import { SHORTCUT_CATEGORY_LABELS } from "./shortcutSearch";
import { UNSET_SHORTCUT_TEXT } from "@/components/KeyboardShortcuts/unsetShortcutText";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { quoteName } from "@/utils/joinWords";
import { searchPlaceholder } from "@/utils/searchHighlight";
import { flashSettingsAnchor, settingAnchor, settingAnchorProps } from "./settingsAnchors";
/**
 * Searchable text of a keybinding: its label, action id, category, and its
 * currently-effective combo string. Module-level so the {@link useListFilter}
 * memo stays stable across renders.
 */
const keybindingFields: ListFilterFields<KeyBinding> = (binding) => {
  const effective = getEffectiveCombo(binding.action);
  const combo = effective ?? binding.winLinuxDefault;
  // "unbound" stays findable as an alias of the word the row shows (#8538).
  const comboStr = isUnboundCombo(effective)
    ? `${UNSET_SHORTCUT_TEXT} unbound`
    : effective
      ? (formatActionBindings(binding.action) ?? "")
      : combo
        ? formatBindingForDisplay(combo)
        : "";
  // A changed row is findable by the tag it shows (#8913).
  const custom = isActionCustomized(binding.action) ? "custom changed" : "";
  return [binding.label, binding.action, binding.category, comboStr, custom];
};

const CATEGORY_LABELS = SHORTCUT_CATEGORY_LABELS;

const CATEGORY_ORDER: ShortcutCategory[] = [
  "general",
  "clipboard",
  "terminal",
  "navigation",
  "tab-groups",
  "editor",
  "remote-desktop",
];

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
  otherLabel: string,
  reset: boolean
): string {
  const keys = quoteName(formatBindingForDisplay(combo));
  const what = reset ? `The default ${keys}` : keys;
  return (
    `${what} is already used by ${quoteName(otherLabel)}. ` +
    `Reassign it to ${binding.label} (${otherLabel} loses it), or cancel to keep both ` +
    `shortcuts unchanged.`
  );
}

/** Human-readable effective binding of `action` ("not set" when it has none). */
function describeEffective(action: string): string {
  return formatActionBindings(action) ?? UNSET_SHORTCUT_TEXT.toLowerCase();
}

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
  /** Called once {@link requestedQuery} is in the search box. */
  onRequestedQueryApplied?: () => void;
}

/**
 * The bindings whose label, action, group or keys contain every word of
 * `query`, in any order (#7139), as the Settings search matches.
 */
function filterBindings(bindings: KeyBinding[], query: string): KeyBinding[] {
  const words = searchWords(query);
  if (words.length === 0) return bindings;
  return bindings.filter((binding) =>
    containsEveryWord(keybindingFields(binding).filter(Boolean).join(" "), words)
  );
}

export function KeyboardSettings({
  visibleFields,
  requestedQuery = null,
  requestedAction = null,
  onRequestedQueryApplied,
}: KeyboardSettingsProps) {
  const [recordingAction, setRecordingAction] = useState<string | null>(null);
  // A refused or conflicting recording, shown under the recorded row (#5842).
  const [notice, setNotice] = useState<(RowNotice & { action: string }) | null>(null);
  // Text of the polite live region that tells screen-reader users what a
  // rebinding did: recording started, binding set/cleared/reset, or cancelled.
  const [announcement, setAnnouncement] = useState("");
  // The overlay shows only this platform (#4711); the exported cheat sheet can
  // still list every platform for sharing.
  const [cheatSheetAllPlatforms, setCheatSheetAllPlatforms] = useState(false);
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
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
  // "Custom only" lists just the shortcuts the user changed (#8913).
  const [customOnly, setCustomOnly] = useState(false);
  // Not memoized: a rebinding changes which rows are custom (forceRender).
  const filteredBindings = filterBindings(bindings, query).filter(
    (binding) => !customOnly || isActionCustomized(binding.action)
  );
  const customCount = bindings.filter(
    (b) => isShortcutCategoryVisible(b.category, experimental) && isActionCustomized(b.action)
  ).length;
  // The row to bring into view and focus once it is rendered (#8406).
  const [focusAction, setFocusAction] = useState<string | null>(null);
  useEffect(() => {
    if (requestedQuery === null && requestedAction === null) return;
    setQuery(requestedQuery ?? "");
    if (requestedAction !== null) {
      setCustomOnly(false);
      setFocusAction(requestedAction);
    }
    onRequestedQueryApplied?.();
  }, [requestedQuery, requestedAction, onRequestedQueryApplied]);

  const persistOverrides = useCallback(() => {
    const overrideEntries = getOverrides();
    updateSettingsWith((s) => ({
      ...s,
      keybindingOverrides: overrideEntries.length > 0 ? overrideEntries : undefined,
    }));
    forceRender((n) => n + 1);
  }, [updateSettingsWith]);

  // A reset or import replaces every custom binding, so it asks first when there
  // are any to lose, and offers a 10 s Undo afterwards (#5375).
  const [pendingReplace, setPendingReplace] = useState<PendingReplace | null>(null);

  /** Replace all overrides with `entries`, then offer an Undo that restores them. */
  const replaceOverrides = useCallback(
    (entries: KeybindingOverrideEntry[], message: string) => {
      const snapshot = getOverrides();
      if (entries.length === 0) clearOverrides();
      else setOverrides(entries);
      persistOverrides();
      showUndoToast(message, {
        testId: "keybinding-undo-toast",
        onUndo: () => {
          restoreKeybindings(snapshot);
          forceRender((n) => n + 1);
        },
      });
    },
    [persistOverrides]
  );

  /** Run `replace` at once when nothing custom would be lost, else confirm first. */
  const confirmReplace = useCallback((replace: PendingReplace) => {
    if (getOverrides().length === 0) replace.apply();
    else setPendingReplace(replace);
  }, []);

  const handleResetAll = useCallback(() => {
    confirmReplace({
      title: "Reset to safer defaults?",
      summary: `${customBindingCount(getOverrides().length)} will be replaced with the built-in defaults.`,
      confirmLabel: "Reset",
      apply: () => replaceOverrides([], "Keyboard shortcuts reset to safer defaults"),
    });
  }, [confirmReplace, replaceOverrides]);

  // JSON export/import of the current keybinding overrides, reusing the
  // shared flat-sidebar file dialog flow. A cancelled dialog is a silent no-op.
  const exportKeybindingsToFile = useJsonFileExport("keyboard shortcuts");
  const importKeybindingsFromFile = useJsonFileImport("keyboard shortcuts");

  const handleExportJson = useCallback(() => {
    void exportKeybindingsToFile({
      defaultPath: "termihub-keyboard-shortcuts.json",
      content: () => serializeKeybindings(getOverrides()),
      successMessage: "Exported keyboard shortcuts",
    });
  }, [exportKeybindingsToFile]);

  // The envelope is validated before any override is applied, so a malformed file
  // surfaces an error toast and leaves the existing bindings untouched. A valid
  // one always opens the preview first (#8911): nothing changes until Import.
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const handleImportJson = useCallback(() => {
    void importKeybindingsFromFile(async (json) => {
      const { bindings: entries, platform } = parseKeybindingFile(json);
      const conversion = modifierConversionFor(platform);
      const mac = currentKeybindingPlatform() === "mac";
      // A file from before the platform field: offer the conversion, off.
      const unknownPlatformMeta = platform === null && !mac ? countMetaEntries(entries) : 0;
      setPendingImport({
        entries,
        conversion: conversion ?? (unknownPlatformMeta > 0 ? "cmd-to-ctrl" : null),
        convert: conversion !== null,
        unknownPlatformMeta,
        take: new Set(),
      });
    });
  }, [importKeybindingsFromFile]);

  const importPlan = useMemo(() => {
    if (!pendingImport) return null;
    const { entries, conversion, convert } = pendingImport;
    const converted =
      conversion && convert ? convertKeybindingEntries(entries, conversion) : entries;
    return planKeybindingImport(converted, { passthrough: passthroughEnabled });
  }, [pendingImport, passthroughEnabled]);

  /** Import: apply what the preview lists, then offer the standard Undo. */
  const confirmImport = useCallback(() => {
    if (!pendingImport || !importPlan) return;
    const snapshot = getOverrides();
    const applied = applyKeybindingImport(importPlan, pendingImport.take);
    setPendingImport(null);
    persistOverrides();
    showUndoToast(importResultText(applied, pendingImport.entries.length - applied), {
      testId: "keybinding-undo-toast",
      onUndo: () => {
        restoreKeybindings(snapshot);
        forceRender((n) => n + 1);
      },
    });
  }, [pendingImport, importPlan, persistOverrides]);

  /** Show `text` under `binding`'s row; the role="alert" line announces it assertively. */
  const showNotice = useCallback((binding: KeyBinding, notice: RowNotice) => {
    setRecordingAction(null);
    // Clear the polite region so the two do not talk over each other.
    setAnnouncement("");
    setNotice({ action: binding.action, ...notice });
  }, []);

  const handleResetOne = useCallback(
    (binding: KeyBinding) => {
      // The default may be another action's by now (#8910): ask, as a recording does.
      const conflict = checkResetConflict(binding.action);
      if (conflict) {
        const other = bindings.find((b) => b.action === conflict.other);
        const text = takenNoticeText(binding, conflict.combo, other?.label ?? conflict.other, true);
        showNotice(binding, {
          text,
          conflict: other ? { combo: conflict.combo, other, reset: true } : undefined,
        });
        return;
      }
      setOverride(binding.action, null);
      persistOverrides();
      setNotice(null);
      setAnnouncement(`${binding.label} shortcut reset to ${describeEffective(binding.action)}.`);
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
      setAnnouncement(`${binding.label} shortcut cleared.`);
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

      // Plain function keys stay with terminal programs (#4773).
      if (takesKeyFromTerminalPrograms(action, combo)) {
        showNotice(binding, { text: terminalKeyRejectionText(binding.label, combo) });
        return;
      }

      const conflict = checkConflict(combo, action);
      if (conflict) {
        const other = bindings.find((b) => b.action === conflict);
        const text = takenNoticeText(binding, combo, other?.label ?? conflict, false);
        showNotice(binding, { text, conflict: other ? { combo, other } : undefined });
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
  }, [focusAction, query, customOnly]);

  /**
   * "Show": go to the action that already has the shortcut (#8406), also when
   * the shortcut search hides its row. The notice stays, to come back to.
   */
  const handleShowConflict = useCallback(
    (other: KeyBinding) => {
      if (!filteredBindings.some((b) => b.action === other.action)) {
        setQuery("");
        setCustomOnly(false);
      }
      setFocusAction(other.action);
    },
    [filteredBindings]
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
      setAnnouncement(
        `${binding.label} shortcut set to ${keys}. ${other.label} is now ${describeEffective(other.action)}.`
      );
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

  // A search that matches only the switches above the table shows just those.
  if (visibleFields && !visibleFields.has("keybindings")) {
    if (!hasVisibleKeyboardField(visibleFields)) return null;
    return (
      <div className="settings-panel__category">
        <SettingsSectionHeading>Keyboard shortcuts</SettingsSectionHeading>
        <KeyboardBehaviourFields visibleFields={visibleFields} />
      </div>
    );
  }

  // Keys two actions share however they came in (#8910), marked on both rows.
  const collisions = findKeybindingCollisions();

  const groupedBindings = CATEGORY_ORDER.map((cat) => ({
    category: cat,
    label: CATEGORY_LABELS[cat],
    // A two-key action's rows stay together (#6549).
    bindings: orderKeyPairs(filteredBindings.filter((b) => b.category === cat)),
  })).filter((g) => g.bindings.length > 0 && isShortcutCategoryVisible(g.category, experimental));

  return (
    <div className="settings-panel__category">
      <SettingsSectionHeading>Keyboard shortcuts</SettingsSectionHeading>

      <KeyboardBehaviourFields />

      {/* The table's own search, labelled and placed right above the table, so
          it never reads as a second copy of the Settings search over the page
          (#8538). */}
      <Field
        {...settingAnchorProps(settingAnchor("keybindings"))}
        label="Find a shortcut by name or key"
        htmlFor={searchId}
        className="keyboard-settings__search"
        labelTestId="keyboard-settings-search-label"
      >
        <div className="keyboard-settings__search-row">
          <SearchInput
            id={searchId}
            placeholder={searchPlaceholder("shortcuts")}
            value={query}
            onValueChange={setQuery}
            clearLabel="Clear shortcut search"
            data-testid="keyboard-settings-search"
          />
          <Chip
            label={`Custom only · ${customCount}`}
            pressed={customOnly}
            onPressedChange={setCustomOnly}
            data-testid="keyboard-settings-custom-only"
          />
        </div>
      </Field>

      {/* The page-wide actions sit above the 86 rows, not below them (#8913). */}
      <div className="keyboard-settings__actions">
        {customCount > 0 && (
          <Button
            variant="secondary"
            size="sm"
            icon={<RotateCcw size={ICON_SIZE.sm} />}
            onClick={handleResetAll}
            data-testid="keyboard-settings-reset-all"
            title="Restore the built-in defaults, which are chosen to avoid common shell, tmux, vim, and SSH conflicts on Windows and Linux."
          >
            Reset to safer defaults
          </Button>
        )}
        <Button
          variant="secondary"
          size="sm"
          icon={<Download size={ICON_SIZE.sm} />}
          onClick={() =>
            void exportCheatSheet(cheatSheetAllPlatforms ? "all" : "current", { experimental })
          }
          data-testid="keyboard-settings-export-pdf"
          title="Save a one-page HTML cheat sheet of all shortcuts"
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
        <Button
          variant="secondary"
          size="sm"
          icon={<ExportIcon size={ICON_SIZE.sm} />}
          onClick={handleExportJson}
          data-testid="keyboard-settings-export-json"
          title="Export your custom keyboard shortcuts to a JSON file"
        >
          Export shortcuts
        </Button>
        <Button
          variant="secondary"
          size="sm"
          icon={<ImportIcon size={ICON_SIZE.sm} />}
          onClick={handleImportJson}
          data-testid="keyboard-settings-import-json"
          title="Import keyboard shortcuts from a JSON file, replacing your custom bindings"
        >
          Import shortcuts
        </Button>
      </div>

      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        data-testid="keyboard-settings-announcement"
      >
        {announcement}
      </div>

      <p className="keyboard-settings__legend" data-testid="keyboard-settings-legend">
        Rows marked <span className="keyboard-settings__custom-tag">Custom</span> are shortcuts you
        changed; every other row uses its default. Clear removes a shortcut, Reset to default brings
        back the built-in one.
      </p>

      {groupedBindings.length === 0 && (
        <EmptyState
          announce
          title={customOnly ? "No custom shortcuts" : "No shortcuts match"}
          description={
            customOnly && customCount === 0
              ? "Every shortcut uses its default."
              : "Try other words, or clear the search."
          }
          data-testid="keyboard-settings-no-match"
        />
      )}

      {groupedBindings.map((group) => (
        <div key={group.category} className="keyboard-settings__group">
          <h4
            className="keyboard-settings__group-title"
            data-testid={`keyboard-settings-group-title-${group.category}`}
          >
            {group.label}
          </h4>
          <table className="keyboard-settings__table">
            <thead>
              <tr>
                <th>Action</th>
                <th>Binding</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {group.bindings.map((binding, i) => (
                <KeybindingRow
                  key={binding.action}
                  binding={binding}
                  name={settingsRowLabel(binding, bindings)}
                  pairNote={pairKeyNote(binding, bindings)}
                  joinsNext={group.bindings[i + 1]?.sameActionAs === binding.action}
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
                  onReassign={() =>
                    notice?.conflict &&
                    handleReassign(
                      binding,
                      notice.conflict.combo,
                      notice.conflict.other,
                      notice.conflict.reset
                    )
                  }
                  onShowConflict={
                    notice?.conflict
                      ? () => notice.conflict && handleShowConflict(notice.conflict.other)
                      : undefined
                  }
                  onDismissNotice={() => setNotice(null)}
                />
              ))}
            </tbody>
          </table>
        </div>
      ))}

      <ConfirmDialog
        open={pendingReplace !== null}
        title={pendingReplace?.title ?? ""}
        variant="danger"
        message={pendingReplace?.summary ?? ""}
        confirmLabel={pendingReplace?.confirmLabel ?? "Confirm"}
        confirmVariant="danger"
        testIdBase="confirm-keybinding-replace"
        data-testid="confirm-keybinding-replace-dialog"
        onConfirm={() => {
          const replace = pendingReplace;
          setPendingReplace(null);
          replace?.apply();
        }}
        onCancel={() => setPendingReplace(null)}
      />
      <ConfirmDialog
        open={pendingImport !== null}
        title="Import shortcuts?"
        variant="danger"
        size="lg"
        message={
          importPlan && pendingImport
            ? importSummary(importPlan, takenCount(importPlan, pendingImport.take))
            : ""
        }
        confirmLabel="Import"
        confirmVariant="danger"
        testIdBase="confirm-keybinding-import"
        data-testid="confirm-keybinding-import-dialog"
        onConfirm={confirmImport}
        onCancel={() => setPendingImport(null)}
      >
        {pendingImport && importPlan && (
          <KeybindingImportPreview
            plan={importPlan}
            conversion={pendingImport.conversion}
            convert={pendingImport.convert}
            onConvertChange={(convert) =>
              setPendingImport((p) => (p ? { ...p, convert, take: new Set() } : p))
            }
            unknownPlatformMeta={pendingImport.unknownPlatformMeta}
            take={pendingImport.take}
            onTakeChange={(action, take) =>
              setPendingImport((p) => {
                if (!p) return p;
                const next = new Set(p.take);
                if (take) next.add(action);
                else next.delete(action);
                return { ...p, take: next };
              })
            }
          />
        )}
      </ConfirmDialog>
    </div>
  );
}

/** A shortcuts file awaiting its preview's confirmation (#8911). */
interface PendingImport {
  /** The file's entries, as written (before any conversion). */
  entries: KeybindingOverrideEntry[];
  /** The Cmd/Ctrl conversion the preview offers, or `null` for none. */
  conversion: ModifierConversion | null;
  convert: boolean;
  /** Cmd entries of a file without a platform, read on Windows or Linux. */
  unknownPlatformMeta: number;
  /** The conflicts the user chose to take, by action. */
  take: Set<string>;
}

/**
 * "3 custom bindings will be replaced. 2 shortcuts from this file will change,
 * 1 will not." `taken` counts the conflicts the user ticked.
 */
function importSummary(plan: KeybindingImportPlan, taken: number): string {
  const replaced = `${customBindingCount(getOverrides().length)} will be replaced.`;
  const changes = plan.changes.length + taken;
  const left = plan.conflicts.length + plan.skipped.length - taken;
  const change = `${changes} shortcut${changes === 1 ? "" : "s"} from this file will change`;
  return left > 0 ? `${replaced} ${change}, ${left} will not.` : `${replaced} ${change}.`;
}

/** How many of the plan's conflicts are ticked in `take`. */
function takenCount(plan: KeybindingImportPlan, take: ReadonlySet<string>): number {
  return plan.conflicts.filter((c) => take.has(c.entry.action)).length;
}

/** A reset of all keybindings awaiting confirmation (#5375). */
interface PendingReplace {
  title: string;
  /** What changes, e.g. "3 custom bindings will be replaced with …". */
  summary: string;
  confirmLabel: string;
  apply: () => void;
}
