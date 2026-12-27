import type React from "react";
import type { SettingsField } from "@/types/schema";
import {
  DetectedTargetPicker,
  type ComboboxOption,
  type DetectedTargetStatus,
} from "@/components/ui";
import { staleSelectMessage } from "@/utils/staleSelectValue";

/**
 * Renders one schema field as a detected-target picker (#9505): the schema
 * lists what this computer detected (e.g. WSL distributions) and the form
 * supplies how to detect again and how to word the status line.
 */
export interface DetectedTargetSource {
  /** Key of the schema field shown as the picker. */
  key: string;
  /**
   * Key of the schema notice that carries why the list could not be read
   * (e.g. WSL's `distributionListUnreadable`). The notice is not rendered on
   * its own: its message becomes the picker's status line.
   */
  unavailableNoticeKey?: string;
  /** Detect again. Absent where this computer cannot (an agent's form). */
  onRefresh?: () => Promise<void>;
  /** Accessible name of the refresh button (only shown with `onRefresh`). */
  refreshLabel?: string;
  /** Accessible name of the list's chevron. */
  toggleLabel: string;
  /**
   * Run {@link onRefresh} once when the field is shown. Defaults to whether
   * `onRefresh` is set; a list that rarely changes (the local shells) opts out.
   */
  refreshOnShow?: boolean;
  /**
   * The "N found" text for `count` (never 0). Absent: no status line, for
   * suggestions nothing detected (the Docker shells, #9582).
   */
  countText?: (count: number) => string;
  /** The "None found — what to do" text. */
  emptyText?: React.ReactNode;
  /** Shapes the unreadable-list message (e.g. a command shown as code). */
  formatReason?: (message: string) => React.ReactNode;
  /** The option to mark "default"; defaults to the schema field's default. */
  defaultValue?: string;
  /** A short fact about the picked value, leading the status line. */
  note?: (value: string) => React.ReactNode;
  /** Whether a value counts as listed; defaults to an exact option value. */
  isListed?: (value: string) => boolean;
  /** The line for a value the list lacks; defaults to the stale-select message. */
  unlistedHint?: (value: string) => React.ReactNode;
}

/** Props for {@link SchemaTargetField}. */
interface SchemaTargetFieldProps {
  field: SettingsField;
  value: unknown;
  onChange: (v: unknown) => void;
  source: DetectedTargetSource;
  /** The schema notice's message when the list could not be read. */
  unavailableReason?: string;
  /** The control's `id`, `aria-describedby` and invalid state from DynamicField. */
  a11y: { id: string; describedBy?: string; invalid: boolean };
  testIdBase: string;
}

/**
 * A schema `select` or `combobox` (or, when the list could not be read,
 * `text`) field shown as the shared detected-target picker (#9505, #9582): the
 * listed values to pick from, the default marked "default", one refresh button
 * that is also run once when the field is shown (unless the source opts out),
 * and one status line when the source counts what it found.
 */
export function SchemaTargetField({
  field,
  value,
  onChange,
  source,
  unavailableReason,
  a11y,
  testIdBase,
}: SchemaTargetFieldProps) {
  const ft = field.fieldType;
  const listed = ft.type === "select" || ft.type === "combobox" ? ft.options : [];
  const options: ComboboxOption[] = listed.map((o) => ({
    value: o.value,
    label: o.label,
    description: o.description,
  }));
  const currentValue = typeof value === "string" ? value : "";
  const status: DetectedTargetStatus | undefined =
    unavailableReason !== undefined
      ? {
          state: "unavailable",
          text: source.formatReason ? source.formatReason(unavailableReason) : unavailableReason,
        }
      : !source.countText
        ? undefined
        : options.length === 0
          ? { state: "empty", text: source.emptyText }
          : { state: "found", text: source.countText(options.length) };
  const unlistedHint = !currentValue
    ? undefined
    : source.unlistedHint
      ? source.unlistedHint(currentValue)
      : staleSelectMessage(currentValue);

  return (
    <DetectedTargetPicker
      id={a11y.id}
      value={currentValue}
      onChange={(text) => onChange(text || undefined)}
      options={options}
      defaultValue={
        source.defaultValue ?? (typeof field.default === "string" ? field.default : undefined)
      }
      toggleLabel={source.toggleLabel}
      placeholder={field.placeholder}
      aria-required={field.required || undefined}
      aria-describedby={a11y.describedBy}
      error={a11y.invalid}
      data-testid={testIdBase}
      status={status}
      note={currentValue && source.note ? source.note(currentValue) : undefined}
      onRefresh={source.onRefresh}
      refreshLabel={source.refreshLabel}
      refreshOnShow={source.refreshOnShow ?? source.onRefresh !== undefined}
      unlistedHint={unlistedHint}
      isListed={source.isListed}
    />
  );
}
