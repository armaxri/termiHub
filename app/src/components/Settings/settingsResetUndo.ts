/**
 * Undo for a Settings reset (#8912). A per-setting "Reset to default" and the
 * page's "Reset this page" both offer the app's standard Undo toast
 * (`showUndoToast`). The panel provides how to read the document as it stands
 * (with any edit still waiting for its debounced save) and how to put fields
 * back through its own save; the rules in `settingDefaultRules` say which
 * fields a reset changes.
 */
import { createContext, useCallback, useContext } from "react";
import type { AppSettings } from "@/types/connection";
import type { SettingsPatch } from "@/store/settingsPatch";
import { announce } from "@/services/announcer";
import { showUndoToast } from "@/utils/undoableDelete";
import type { SettingDefaultState } from "./settingDefault";
import { hasDocumentReset, resetUndoPatch } from "./settingDefaultRules";
import { ANCHOR_CONTROLS } from "./settingsAnchors";
import { SETTINGS_FIELD_ATTR } from "./settingsSavedAck";

/** What the Settings panel lends its fields for undoing a reset. */
export interface SettingsResetApi {
  /** The settings document as it stands, pending edits included. */
  snapshot: () => AppSettings;
  /** Put the patch's fields back through the panel's save. */
  restore: (patch: SettingsPatch) => void;
}

/** Provided by the Settings panel; `null` outside it (no Undo then). */
export const SettingsResetContext = createContext<SettingsResetApi | null>(null);

/** Test id of the Undo toast after a per-setting reset. */
export const SETTING_RESET_UNDO_TEST_ID = "settings-reset-undo-toast";

/** The toast and announcement after resetting the setting named `label`. */
export function settingResetMessage(label: string): string {
  return `${label} reset to default`;
}

/** The {@link SettingsField} wrapper with id `fieldId`, if shown. */
function findField(fieldId: string): Element | undefined {
  return Array.from(document.querySelectorAll(`[${SETTINGS_FIELD_ATTR}]`)).find(
    (el) => el.getAttribute(SETTINGS_FIELD_ATTR) === fieldId
  );
}

/**
 * Put focus on the control of the field `fieldId` (#8912): the "Reset to
 * default" button goes away once the setting is at its default, so focus would
 * otherwise fall to the page. The label row (help, marker) is skipped.
 */
export function focusSettingsFieldControl(fieldId: string): void {
  const field = findField(fieldId);
  if (!field) return;
  const control = Array.from(field.querySelectorAll<HTMLElement>(ANCHOR_CONTROLS)).find(
    (el) => !el.closest(".settings-form__label-row") && !el.hasAttribute("disabled")
  );
  control?.focus({ preventScroll: true });
}

/**
 * The click handler of a field's "Reset to default" (#8912): runs the page's
 * own reset, moves focus to the field's control, announces the reset and, when
 * the reset is a plain document edit, offers Undo.
 */
export function useSettingReset(
  fieldId: string,
  label: string,
  defaultState: SettingDefaultState | undefined
): () => void {
  const api = useContext(SettingsResetContext);
  return useCallback(() => {
    if (!defaultState) return;
    const id = defaultState.settingId;
    const before = api && id !== undefined && hasDocumentReset(id) ? api.snapshot() : null;
    defaultState.onReset();
    focusSettingsFieldControl(fieldId);
    const message = settingResetMessage(label);
    announce(message, "polite");
    if (!api || !before || id === undefined) return;
    const undo = resetUndoPatch([id], before);
    if (Object.keys(undo).length === 0) return;
    showUndoToast(message, {
      testId: SETTING_RESET_UNDO_TEST_ID,
      onUndo: () => api.restore(undo),
    });
  }, [api, defaultState, fieldId, label]);
}
