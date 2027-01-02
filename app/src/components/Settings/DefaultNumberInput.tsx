import { useEffect, useId, useRef, useState } from "react";
import { Input } from "@/components/ui";
import { clock, type TimerHandle } from "@/utils/clock";
import {
  formatSettingNumber,
  joinIds,
  parseSettingNumber,
  settingNumberError,
  settingsNumberChars,
} from "./settingsNumber";
import { SettingsNumberFrame } from "./SettingsNumberFrame";

export { formatSettingNumber, isAtDefault, settingNumberRule } from "./settingsNumber";

/**
 * How long typing must pause before a valid draft is applied (#7136). Long
 * enough that the "1" on the way to "16" never reaches the terminals.
 */
export const NUMBER_COMMIT_DELAY_MS = 700;

export interface DefaultNumberInputProps {
  /** The stored value; `undefined` means "unset — follow the default". */
  value: number | undefined;
  /** The effective value used while the setting is unset. */
  defaultValue: number;
  /**
   * Called with a new valid value, or `undefined` when the field is cleared or
   * the default value is typed back in (so "unset" keeps meaning "follow the
   * default"). Never called with an out-of-range, fractional or partial value
   * (#7136): it fires on Enter, on blur, or once typing pauses on a valid value.
   */
  onChange: (value: number | undefined) => void;
  /**
   * Receives the inline validation message, or `undefined` once the draft is
   * valid again (#7136). Pass it to {@link SettingsField}'s `error`.
   */
  onErrorChange?: (error: string | undefined) => void;
  min?: number;
  max?: number;
  /** Spinner step and display precision; also the granularity a value must match. */
  step?: number;
  /**
   * Granularity a typed value must match when it differs from `step`, e.g. a
   * spinner that moves by 10 % but accepts any whole percentage. Defaults to
   * `step` (or whole numbers when `step` is unset).
   */
  validStep?: number;
  /** Unit shown after the input, e.g. "px" or "lines" (#5843). */
  unit?: string;
  /** Accessible name of the input; {@link SettingsField} injects it from its label. */
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  /** Prefix of the input's `-input` test id. */
  "data-testid"?: string;
}

/**
 * A numeric setting whose unset value follows a built-in default (#5554,
 * #5632). The input always shows the value in effect as real, full-contrast
 * text — the stored value, or the default while unset — never as placeholder
 * grey. While focused it holds the raw draft, so the field can be cleared and
 * retyped; clearing it (or typing the default) returns the setting to the
 * default. The "Default" marker / "Reset to default" button lives on the label
 * row ({@link SettingDefaultMarker}). The input is sized to its value range
 * and followed by its unit ({@link SettingsNumberFrame}, #5843).
 *
 * The draft stays local while the user types (#7136): a value is applied only
 * when it is inside `min`–`max` and matches the step, and only on Enter, on
 * blur, or after typing pauses for {@link NUMBER_COMMIT_DELAY_MS}. An invalid
 * draft reports a plain message through `onErrorChange`; leaving the field puts
 * the last valid value back.
 *
 * It is a text field with a numeric keyboard hint and the `spinbutton` role,
 * not a native `type="number"` input (#8408): WebKit renders a native number
 * input with the OS region's decimal separator ("1,0" on a German Mac) while
 * the hint said "1.0–2.0". Here {@link formatSettingNumber} formats the value,
 * the hint and the validation message in one locale, typing accepts "." or the
 * locale's own separator, and ArrowUp / ArrowDown still step by `step`.
 */
export function DefaultNumberInput({
  value,
  defaultValue,
  onChange,
  onErrorChange,
  min,
  max,
  step,
  validStep,
  unit,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "data-testid": testId,
}: DefaultNumberInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);
  const unitId = useId();
  const timer = useRef<TimerHandle | undefined>(undefined);
  const shown = draft ?? formatSettingNumber(value ?? defaultValue, step);
  const shownNumber = parseSettingNumber(shown);
  const rules = { min, max, step: validStep ?? step };

  // Report the message to the field (SettingsField renders it under the input).
  useEffect(() => {
    onErrorChange?.(error);
  }, [error, onErrorChange]);

  useEffect(() => () => clock.clearTimeout(timer.current), []);

  // A value set from outside (Reset to default, a zoom shortcut) replaces a
  // stale message left from an abandoned invalid draft. A draft the user has
  // not edited yet still holds the old value: drop it, or leaving the field
  // would write the old value back. Reset moves focus here first (#10211).
  const [seenValue, setSeenValue] = useState(value);
  if (seenValue !== value) {
    setSeenValue(value);
    if (draft === null) setError(undefined);
    else if (draft === formatSettingNumber(seenValue ?? defaultValue, step)) setDraft(null);
  }

  /** Apply `text` when valid; returns whether it was accepted. */
  const commit = (text: string): boolean => {
    clock.clearTimeout(timer.current);
    let next: number | undefined;
    if (text.trim() !== "") {
      const problem = settingNumberError(text, rules);
      if (problem) {
        setError(problem);
        return false;
      }
      const parsed = parseSettingNumber(text);
      next = parsed === defaultValue ? undefined : parsed;
    }
    setError(undefined);
    if (next !== value) onChange(next);
    return true;
  };

  // The pause timer commits through the latest render, so it never applies a
  // stale `onChange` (which closes over the whole settings object).
  const commitRef = useRef(commit);
  useEffect(() => {
    commitRef.current = commit;
  });

  const handleChange = (text: string) => {
    setDraft(text);
    clock.clearTimeout(timer.current);
    // Clear a message as soon as the draft is fixed; a new problem waits for
    // the pause, so "1" on the way to "16" never flashes an error.
    if (text.trim() === "" || settingNumberError(text, rules) === null) {
      setError(undefined);
    }
    if (text.trim() === "") return;
    timer.current = clock.setTimeout(() => commitRef.current(text), NUMBER_COMMIT_DELAY_MS);
  };

  /** ArrowUp / ArrowDown: move the shown value one step, clamped to the range. */
  const stepBy = (direction: 1 | -1) => {
    const unitStep = step ?? 1;
    const current = parseSettingNumber(draft ?? shown);
    const from = Number.isFinite(current) ? current : (value ?? defaultValue);
    const places = String(unitStep).split(".")[1]?.length ?? 0;
    let next = Number((from + direction * unitStep).toFixed(places));
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    handleChange(formatSettingNumber(next, step));
  };

  const handleBlur = () => {
    if (draft !== null) commit(draft);
    setDraft(null);
  };

  return (
    <SettingsNumberFrame
      chars={settingsNumberChars(min, max, step)}
      unit={unit}
      unitId={unitId}
      data-testid={testId}
    >
      <Input
        className="settings-number__input"
        type="text"
        role="spinbutton"
        inputMode={step !== undefined && !Number.isInteger(step) ? "decimal" : "numeric"}
        autoComplete="off"
        spellCheck={false}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Number.isFinite(shownNumber) ? shownNumber : undefined}
        aria-valuetext={shown}
        value={shown}
        error={error !== undefined}
        onFocus={() => setDraft(shown)}
        onBlur={handleBlur}
        onKeyDown={(e) => {
          if (e.key === "Enter" && draft !== null) commit(draft);
          else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            stepBy(e.key === "ArrowUp" ? 1 : -1);
          }
        }}
        onChange={(e) => handleChange(e.target.value)}
        aria-label={ariaLabel}
        aria-describedby={joinIds(ariaDescribedBy, unit ? unitId : undefined)}
        aria-invalid={ariaInvalid ?? (error !== undefined || undefined)}
        data-testid={testId ? `${testId}-input` : undefined}
      />
    </SettingsNumberFrame>
  );
}
