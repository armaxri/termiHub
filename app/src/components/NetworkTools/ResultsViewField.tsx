import { Field, Select, type SelectOption } from "@/components/ui";

interface ResultsViewFieldProps {
  /** Unique id for the trigger (label target). */
  id: string;
  /** The visible label, e.g. "Order" or "Show". */
  label: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  /** Accessible name of the trigger, e.g. "Result order". */
  ariaLabel: string;
  "data-testid"?: string;
}

/**
 * One results view control in a {@link ResultsBar} (#9811): an inline label and
 * a compact select that changes how the results are listed, at once. Every
 * network tool draws its view controls with this, so they look and behave alike.
 */
export function ResultsViewField({
  id,
  label,
  value,
  options,
  onChange,
  ariaLabel,
  "data-testid": testId,
}: ResultsViewFieldProps) {
  return (
    <Field className="network-panel__view-field" label={label} htmlFor={id}>
      <Select
        id={id}
        value={value}
        onChange={onChange}
        options={options}
        aria-label={ariaLabel}
        data-testid={testId}
      />
    </Field>
  );
}
