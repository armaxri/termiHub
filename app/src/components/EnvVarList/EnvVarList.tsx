import { useId } from "react";
import { Plus, X } from "lucide-react";

import { Button, Field, Input, Tooltip, TooltipProvider } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  ENV_SECRET_NAME_WARNING,
  envVarRowError,
  looksLikeSecretName,
  type EnvVarRow,
} from "@/utils/envVars";

import "./EnvVarList.css";

/** Props for {@link EnvVarList}. */
export interface EnvVarListProps {
  /** The rows being edited (blank rows included; they are dropped on save). */
  rows: readonly EnvVarRow[];
  /** Called with the edited rows. */
  onChange: (next: EnvVarRow[]) => void;
  /**
   * Base for every `data-testid`: `<base>-key-<n>`, `<base>-value-<n>`,
   * `<base>-field-<n>`, `<base>-remove-<n>` and `<base>-add`.
   */
  testIdBase: string;
}

/**
 * The name/value rows of an environment variable list, shared by the workspace
 * editor and the connection editor (#6995). Each row has a labelled Name and
 * Value field, the shared name validation (invalid, duplicate, missing name)
 * and a warning on a name that looks like a secret. The caller says what the
 * variables apply to and that they are stored in plain text.
 */
export function EnvVarList({ rows, onChange, testIdBase }: EnvVarListProps) {
  const baseId = useId();

  const updateRow = (index: number, patch: Partial<EnvVarRow>) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const removeRow = (index: number) => onChange(rows.filter((_, i) => i !== index));
  const addRow = () => onChange([...rows, { key: "", value: "" }]);

  // Own provider, so the remove buttons' tooltips work wherever a form renders.
  return (
    <TooltipProvider>
      <div className="env-var-list" data-testid={testIdBase}>
        {rows.map((row, index) => {
          const n = index + 1;
          const error = envVarRowError(rows, index);
          const secret = !error && looksLikeSecretName(row.key);
          const keyId = `${baseId}-key-${index}`;
          const valueId = `${baseId}-value-${index}`;
          const hintId = secret ? `${keyId}-hint` : undefined;
          return (
            <div key={index} className="env-var-list__row">
              <Field
                label="Name"
                htmlFor={keyId}
                error={error ?? undefined}
                errorTestId={`${testIdBase}-error-${index}`}
                hint={secret ? ENV_SECRET_NAME_WARNING : undefined}
                hintId={hintId}
                hintVariant="warning"
                data-testid={`${testIdBase}-field-${index}`}
              >
                <Input
                  id={keyId}
                  value={row.key}
                  placeholder="NAME"
                  aria-label={`Variable name ${n}`}
                  aria-describedby={hintId}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  onChange={(e) => updateRow(index, { key: e.target.value })}
                  data-testid={`${testIdBase}-key-${index}`}
                />
              </Field>
              <Field label="Value" htmlFor={valueId}>
                <Input
                  id={valueId}
                  value={row.value}
                  aria-label={`Value ${n}`}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  onChange={(e) => updateRow(index, { value: e.target.value })}
                  data-testid={`${testIdBase}-value-${index}`}
                />
              </Field>
              <Tooltip content="Remove variable" side="top">
                <Button
                  variant="ghost"
                  size="xs"
                  iconOnly
                  className="env-var-list__remove"
                  aria-label={`Remove variable ${n}`}
                  onClick={() => removeRow(index)}
                  data-testid={`${testIdBase}-remove-${index}`}
                >
                  <X size={ICON_SIZE.xs} />
                </Button>
              </Tooltip>
            </div>
          );
        })}
        <div>
          <Button variant="secondary" size="sm" onClick={addRow} data-testid={`${testIdBase}-add`}>
            <Plus size={ICON_SIZE.xs} />
            Add variable
          </Button>
        </div>
      </div>
    </TooltipProvider>
  );
}
