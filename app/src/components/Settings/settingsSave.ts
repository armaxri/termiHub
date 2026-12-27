import { createContext, useContext, useMemo } from "react";
import { useAppStore } from "@/store/appStore";
import type { AppSettings } from "@/types/connection";
import type { AppState } from "@/store/appStore";

type UpdateSettingsWith = AppState["updateSettingsWith"];

/**
 * The one way a Settings control saves a change (#9431).
 *
 * The Settings panel provides it. A save through it shows "Saved" or "Not
 * saved" beside the edited field (#5562), puts the field back when the save
 * fails, and its failure toast names the setting and offers Retry (#7135). A
 * control that writes the settings document by itself gets none of that, so
 * the same switch confirms itself on one page and stays silent on the next.
 *
 * `app/src/test/settingsSavePath.guard.test.ts` keeps Settings controls from
 * calling the store's `updateSettingsWith` directly.
 */

/** How a shared save reports itself, beyond the edited field. */
export interface SharedSettingsSaveOptions {
  /**
   * The setting's visible name, for the failure toast. Leave it out for a
   * control inside a `SettingsField`: the field's label names it.
   */
  setting?: string;
  /**
   * What the toast's Retry runs instead of saving the change again: for a
   * control whose change also has a backend side effect (auto-lock, update
   * check), so Retry repeats the whole change.
   */
  retry?: () => void;
  /** Called when the save failed, after the field was put back. */
  onFailed?: (err: unknown) => void;
}

/**
 * Save the change `update` makes to the freshest settings document. Resolves
 * with whether it saved; never rejects.
 */
export type SaveSettings = (
  update: (latest: AppSettings) => AppSettings,
  options?: SharedSettingsSaveOptions
) => Promise<boolean>;

/**
 * The save of a control shown outside the Settings panel (the updates overlay,
 * a component test): the store's save, still with the setting's name and a
 * Retry on failure.
 */
function storeSave(updateSettingsWith: UpdateSettingsWith): SaveSettings {
  const save: SaveSettings = (update, options = {}) => {
    let failed = false;
    // Wrapped: a test double may not return the store's promise.
    return Promise.resolve(
      updateSettingsWith(update, {
        ...(options.setting !== undefined ? { setting: options.setting } : {}),
        retry: options.retry ?? (() => void save(update, options)),
        onFailed: (err) => {
          failed = true;
          options.onFailed?.(err);
        },
      })
    ).then(() => !failed);
  };
  return save;
}

/** The shared save; the Settings panel provides its own (#9431). */
export const SettingsSaveContext = createContext<SaveSettings | null>(null);

/** The shared Settings save (#9431): every Settings control saves through it. */
export function useSettingsSave(): SaveSettings {
  const panelSave = useContext(SettingsSaveContext);
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
  const fallback = useMemo(() => storeSave(updateSettingsWith), [updateSettingsWith]);
  return panelSave ?? fallback;
}
