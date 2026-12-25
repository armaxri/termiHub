import type { ReactElement, ReactNode } from "react";
import { isValidElement, useId } from "react";
import { Field } from "../ui/Field";
import type { FieldHintVariant } from "../ui/Field";
import { Toggle } from "../ui/Toggle";
import { SettingsHelpTip } from "./SettingsHelpTip";
import { SettingDefaultMarker } from "./SettingDefaultMarker";
import type { SettingDefaultState } from "./settingDefault";
import { settingAnchorProps } from "./settingsAnchors";
import { useSettingReset } from "./settingsResetUndo";
import {
  SETTINGS_FIELD_ATTR,
  SettingsNotSavedMark,
  SettingsSavedMark,
  useSaveStatusFor,
} from "./settingsSavedAck";

/** Visual variant applied to the field's hint text. */
export type SettingsHintVariant = FieldHintVariant;

/**
 * Settings row layout. `"inline"` puts the label and its hint on the left and the
 * control right-aligned (toggles, action buttons); `"stack"` renders label, then
 * the control, then the hint (inputs, selects).
 */
export type SettingsFieldLayout = "stack" | "inline";

/** Controls compact enough to sit right-aligned beside their label. */
const INLINE_CONTROLS: ReadonlySet<unknown> = new Set([Toggle]);

/**
 * Pick the row layout for a settings control: a {@link Toggle} renders inline;
 * everything else (inputs, selects, composite controls) stacks. Action buttons
 * go in {@link SettingsFieldProps.actions}, which is always inline.
 */
export function settingsFieldLayout(control: ReactNode): SettingsFieldLayout {
  return isValidElement(control) && INLINE_CONTROLS.has(control.type) ? "inline" : "stack";
}

export interface SettingsFieldProps {
  /**
   * The visible field label. Also derives the control's `aria-label` so the
   * label text is stated once per field instead of being repeated as a manual
   * `aria-label` at each call site.
   */
  label: string;
  /**
   * Optional `id` of the control. When set, a real `<label htmlFor>` points at
   * it (so clicking the label focuses/activates the control) and the control's
   * accessible name comes from that label instead of a derived `aria-label`.
   */
  htmlFor?: string;
  /** Optional explanatory hint rendered below the control. */
  hint?: ReactNode;
  /** Test id of the hint text (e.g. for a one-line grade, #5843). */
  hintTestId?: string;
  /** `id` of the hint text, so the control can name it in `aria-describedby`. */
  hintId?: string;
  /**
   * Notes about this setting shown under its hint and error (#8408, #8453), e.g. the
   * {@link import("./ConnectionOverrideNotice").ConnectionOverrideNotice}.
   * They render inside the field, so they never read as the field above's text.
   */
  notes?: ReactNode;
  /** Hint styling — `"warning"` colors the hint as a caution. Defaults to `"default"`. */
  hintVariant?: SettingsHintVariant;
  /**
   * Optional resolved validation message. When set, an inline error is rendered
   * directly below the control, before the hint and `notes` (#8453), and the control is marked `aria-invalid` and linked to the
   * message via `aria-describedby`.
   */
  error?: ReactNode;
  /**
   * The single control the field wraps (a `Toggle`, `Select`, `input`, etc.).
   * Its `aria-label` is set from {@link SettingsFieldProps.label} unless the
   * control already declares its own. With {@link SettingsFieldProps.actions}
   * it is the row's content below the label instead (a path, a list).
   */
  children?: ReactElement;
  /**
   * The row's action buttons (#8056), with any `InlineStatus` showing their
   * result. Every settings row places them the same way: right-aligned beside
   * the label and hint, moving below them when the row is too narrow. Never put
   * a `Button` in `children` or build a button strip by hand.
   */
  actions?: ReactNode;
  /**
   * Row layout. Defaults to {@link settingsFieldLayout} of the child: inline for
   * a `Toggle`, stacked for everything else; always inline with `actions`.
   */
  layout?: SettingsFieldLayout;
  /**
   * Optional element at the right end of the label row — e.g. a setting's
   * "Default" tag or "Reset to default" button (`SettingDefaultMarker`),
   * kept off the control row so every control spans the same width (#5632).
   */
  labelAccessory?: ReactNode;
  /**
   * Default/changed state of the setting (#7893). When set, the label row
   * shows the shared {@link SettingDefaultMarker}: muted "Default" at the
   * default, a "Reset to default" button once changed. Its test ids default
   * to the control's `data-testid` (`<id>-default`, `<id>-reset`).
   */
  defaultState?: SettingDefaultState;
  /**
   * Longer explanation behind a "?" beside the label (#5843). Keep `hint` to
   * one short line and put limits, retention or long lists here instead.
   */
  help?: ReactNode;
  /** Test id of the "?" button ({@link SettingsHelpTip}). */
  helpTestId?: string;
  /**
   * A `data-settings-anchor` other views deep-link to (#6757), usually
   * `settingAnchor(<registry id>)` (#8736). The panel scrolls the field into
   * view, focuses its control and highlights it briefly.
   */
  anchor?: string;
}

/** The `data-testid` of a field's control, if it declares one. */
function controlTestId(control: ReactElement | undefined): string | undefined {
  if (!control) return undefined;
  const id = (control.props as Record<string, unknown>)["data-testid"];
  return typeof id === "string" ? id : undefined;
}

/**
 * Thin settings-panel binding of the shared {@link Field} primitive: renders the
 * `settings-form__field` label/control/hint scaffold and wires the control's
 * accessible name from the label. It is `Field` with `variant="settings"` (and an
 * optional `htmlFor`), kept as a named wrapper so the many Settings call sites read as
 * `<SettingsField>` and share a single field implementation.
 */
export function SettingsField({
  label,
  htmlFor,
  hint,
  hintTestId,
  hintId,
  hintVariant = "default",
  notes,
  error,
  children,
  actions,
  layout,
  labelAccessory,
  defaultState,
  help,
  helpTestId,
  anchor,
}: SettingsFieldProps): ReactElement {
  // Lets the panel show its "Saved" tick beside this field's label once an
  // edit made here has been auto-saved (#5562), or "Not saved" when that
  // save failed (#7135).
  const fieldId = useId();
  const saveStatus = useSaveStatusFor(fieldId);
  // Focus to the control, an announcement and Undo after a reset (#8912).
  const handleReset = useSettingReset(fieldId, label, defaultState);
  const hasHelp = help !== undefined && help !== null && help !== false;
  const hasActions = actions !== undefined && actions !== null && actions !== false;
  const marker = defaultState ? (
    <SettingDefaultMarker
      isDefault={defaultState.isDefault}
      onReset={handleReset}
      name={label}
      defaultText={defaultState.defaultText}
      data-testid={defaultState.testId ?? controlTestId(children)}
    />
  ) : null;
  return (
    <Field
      {...{ [SETTINGS_FIELD_ATTR]: fieldId }}
      {...(anchor ? settingAnchorProps(anchor) : {})}
      labelAccessory={
        saveStatus || labelAccessory || marker || hasHelp ? (
          <>
            {hasHelp && (
              <SettingsHelpTip name={label} data-testid={helpTestId}>
                {help}
              </SettingsHelpTip>
            )}
            {saveStatus === "saved" && <SettingsSavedMark />}
            {saveStatus === "failed" && <SettingsNotSavedMark />}
            {labelAccessory}
            {marker}
          </>
        ) : undefined
      }
      variant="settings"
      className={hasActions ? "settings-form__field--actions" : undefined}
      details={
        hasActions ? (
          <>
            {children}
            {notes}
          </>
        ) : (
          notes
        )
      }
      layout={hasActions ? "inline" : (layout ?? settingsFieldLayout(children))}
      label={label}
      htmlFor={htmlFor}
      hint={hint}
      hintTestId={hintTestId}
      hintId={hintId}
      hintVariant={hintVariant}
      error={error}
    >
      {hasActions ? (
        // A fragment: the Field leaves it untouched, so the label names the
        // group and each button keeps its own text as its name.
        <>
          <div className="settings-form__field-actions" role="group" aria-label={label}>
            {actions}
          </div>
        </>
      ) : (
        children
      )}
    </Field>
  );
}
