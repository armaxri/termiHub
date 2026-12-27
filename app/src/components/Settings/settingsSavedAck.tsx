import { createContext, useContext, useId, type ReactNode } from "react";
import { Check } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * Inline "Saved" feedback for auto-saved settings (#5562).
 *
 * The panel auto-saves after a short debounce. Its acknowledgment used to sit
 * in the build-info footer, far from the control that changed. Each
 * {@link SettingsField} now tags its wrapper with {@link SETTINGS_FIELD_ATTR};
 * the panel remembers which field the user last interacted with and, once the
 * save lands, names it here so that field shows the tick beside its label.
 * A save that failed shows "Not saved" there instead (#7135).
 */

/** Wrapper attribute carrying a {@link SettingsField}'s id. */
export const SETTINGS_FIELD_ATTR = "data-settings-field";

/** How an auto-save ended: persisted, or failed and put back (#7135). */
export type SettingsSaveStatus = "saved" | "failed";

/** The field acknowledging a save right now, and how the save ended. */
export interface SettingsSaveAck {
  fieldId: string;
  status: SettingsSaveStatus;
}

/** The field currently acknowledging a save, or `null` for none. */
export const SettingsSavedFieldContext = createContext<SettingsSaveAck | null>(null);

/** How the save of the field `fieldId` ended, while it is acknowledged; else `null`. */
export function useSaveStatusFor(fieldId: string): SettingsSaveStatus | null {
  const ack = useContext(SettingsSavedFieldContext);
  return ack?.fieldId === fieldId ? ack.status : null;
}

/**
 * The {@link SettingsField} id that owns `node`, if `node` sits inside a field
 * within `container`. Nodes outside `container` (e.g. a select's portalled
 * option list) yield `undefined`, so the caller can keep its last answer.
 */
export function settingsFieldIdFor(
  node: EventTarget | null,
  container: HTMLElement | null
): string | null | undefined {
  if (!container || !(node instanceof Element) || !container.contains(node)) return undefined;
  return node.closest(`[${SETTINGS_FIELD_ATTR}]`)?.getAttribute(SETTINGS_FIELD_ATTR) ?? null;
}

/**
 * The visual tick shown beside a field's label. Decorative: the panel's
 * persistent live region announces the save to assistive tech.
 */
export function SettingsSavedMark() {
  return (
    <span
      className="settings-panel__saved-mark"
      data-testid="settings-saved-mark"
      aria-hidden="true"
    >
      <Check size={ICON_SIZE.xs} />
      Saved
    </span>
  );
}

/**
 * The mark shown beside a field label when its save failed (#7135): the edit
 * was put back to the stored value. Decorative, like {@link SettingsSavedMark}:
 * the panel's live region announces the failure.
 */
export function SettingsNotSavedMark() {
  return (
    <span
      className="settings-panel__saved-mark settings-panel__saved-mark--failed"
      data-testid="settings-not-saved-mark"
      aria-hidden="true"
    >
      <MEANING_ICONS.failure className={MEANING_TONE_CLASS.failure} size={ICON_SIZE.xs} />
      Not saved
    </span>
  );
}

/** What {@link useSettingsSaveScope} returns. */
export interface SettingsSaveScope {
  /** Spread onto the section's wrapper: saves from inside it land here. */
  scopeProps: Record<typeof SETTINGS_FIELD_ATTR, string>;
  /** "Saved" / "Not saved" while a save from the section shows; else nothing. */
  mark: ReactNode;
}

/**
 * A section whose controls sit outside any field (a list of files, prefixes
 * or shortcuts) acknowledges their saves beside its heading (#9431), as a
 * field does beside its label, instead of in a pill over the page. Put `mark`
 * inside the section heading; it is decorative, the panel's live region
 * announces the save.
 */
export function useSettingsSaveScope(): SettingsSaveScope {
  const id = useId();
  const status = useSaveStatusFor(id);
  return {
    scopeProps: { [SETTINGS_FIELD_ATTR]: id },
    mark:
      status === "saved" ? (
        <SettingsSavedMark />
      ) : status === "failed" ? (
        <SettingsNotSavedMark />
      ) : null,
  };
}
