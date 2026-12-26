import { useCallback, useMemo, useState, type ReactNode } from "react";
import type { KeybindingOverrideEntry } from "@/types/keybindings";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { getOverrides } from "@/services/keybindings";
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
import { useJsonFileExport, useJsonFileImport } from "@/hooks/useJsonFile";
import { ConfirmDialog } from "@/components/ui";
import { showUndoToast } from "@/utils/undoableDelete";
import { KeybindingImportPreview } from "./KeybindingImportPreview";
import { customBindingCount, restoreKeybindings } from "./restoreKeybindings";

/** What {@link useKeybindingFileTransfer} hands to the page that shows the buttons. */
export interface KeybindingFileTransfer {
  /** Save the custom shortcuts to a JSON file; does nothing without any (#9145). */
  exportShortcuts: () => void;
  /** Whether there is a custom shortcut to export; Export is off without one (#9145). */
  hasCustom: boolean;
  /** Pick a shortcuts file and open its preview (#8911). */
  importShortcuts: () => void;
  /** The import preview; render it once on the page. */
  importDialog: ReactNode;
}

/**
 * Keyboard shortcut file export and import (#8914): one implementation for
 * Settings ▸ Keyboard and Settings ▸ Import & migration, so both places
 * behave the same. A cancelled file dialog does nothing. A malformed file
 * shows an error and changes nothing. A valid one opens the preview first
 * (#8911): nothing changes until Import, and Undo follows.
 *
 * `onChanged` runs after the custom bindings change (import or its Undo), so
 * a page listing them can redraw.
 */
export function useKeybindingFileTransfer(onChanged?: () => void): KeybindingFileTransfer {
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
  // A focused terminal keeps the shell's keys while this is on (#8909).
  const passthroughEnabled = useProjectedSettings().terminalKeyPassthrough !== false;

  const exportToFile = useJsonFileExport("keyboard shortcuts");
  const importFromFile = useJsonFileImport("keyboard shortcuts");

  const exportShortcuts = useCallback(() => {
    // Never write an empty shortcuts file that reads as a successful move (#9145).
    if (getOverrides().length === 0) return;
    void exportToFile({
      defaultPath: "termihub-keyboard-shortcuts.json",
      content: () => serializeKeybindings(getOverrides()),
      successMessage: "Exported keyboard shortcuts",
    });
  }, [exportToFile]);

  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const importShortcuts = useCallback(() => {
    void importFromFile(async (json) => {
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
  }, [importFromFile]);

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
    const overrideEntries = getOverrides();
    updateSettingsWith((s) => ({
      ...s,
      keybindingOverrides: overrideEntries.length > 0 ? overrideEntries : undefined,
    }));
    onChanged?.();
    showUndoToast(importResultText(applied, pendingImport.entries.length - applied), {
      testId: "keybinding-undo-toast",
      onUndo: () => {
        restoreKeybindings(snapshot);
        onChanged?.();
      },
    });
  }, [pendingImport, importPlan, updateSettingsWith, onChanged]);

  const taken = importPlan && pendingImport ? takenCount(importPlan, pendingImport.take) : 0;
  // Like the backup and workspace previews: an import that changes nothing
  // is greyed out with the reason, not a no-op followed by an Undo (#8986).
  const nothingChanges =
    importPlan !== null &&
    importPlan.changes.length + taken + importPlan.backToDefault.length === 0;

  // Undo follows, so Import is a normal button, not a destructive one (#8986).
  const importDialog = (
    <ConfirmDialog
      open={pendingImport !== null}
      title="Import shortcuts?"
      size="lg"
      message={importPlan && pendingImport ? importSummary(importPlan, taken) : ""}
      confirmLabel="Import"
      confirmVariant="primary"
      confirmDisabledReason={nothingChanges ? NOTHING_CHANGES_TEXT : undefined}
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
  );

  // Read on every render: this hook re-renders with the settings that hold them.
  const hasCustom = getOverrides().length > 0;

  return { exportShortcuts, hasCustom, importShortcuts, importDialog };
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

/** Why Import is off when it would change nothing (#8986), in the backup's words. */
export const NOTHING_CHANGES_TEXT =
  "Nothing would change: no shortcut from this file would be imported.";

/**
 * "3 custom bindings will be replaced. 2 shortcuts from this file will change,
 * 1 will not." `taken` counts the conflicts the user ticked. Without custom
 * bindings the first sentence is left out: it would warn about nothing (#8986).
 */
function importSummary(plan: KeybindingImportPlan, taken: number): string {
  const custom = getOverrides().length;
  const replaced = custom > 0 ? `${customBindingCount(custom)} will be replaced. ` : "";
  const changes = plan.changes.length + taken;
  const left = plan.conflicts.length + plan.skipped.length - taken;
  const change = `${changes} shortcut${changes === 1 ? "" : "s"} from this file will change`;
  return left > 0 ? `${replaced}${change}, ${left} will not.` : `${replaced}${change}.`;
}

/** How many of the plan's conflicts are ticked in `take`. */
function takenCount(plan: KeybindingImportPlan, take: ReadonlySet<string>): number {
  return plan.conflicts.filter((c) => take.has(c.entry.action)).length;
}
