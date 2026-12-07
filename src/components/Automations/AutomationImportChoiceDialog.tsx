import { useEffect, useState } from "react";
import {
  Button,
  Checkbox,
  type CheckboxChecked,
  Modal,
  RadioGroup,
  type RadioGroupOption,
} from "@/components/ui";
import type { ExistingChoice, ImportConflict } from "@/services/automationFileIo";
import { joinWords } from "@/utils/joinWords";
import "./AutomationImportDialog.css";

/** Props for {@link AutomationImportChoiceDialog}. */
export interface AutomationImportChoiceDialogProps {
  /** The names of the file that are already in the library; `null` closes the dialog. */
  conflicts: readonly ImportConflict[] | null;
  /** Import with these choices, one per name. */
  onImport: (choices: Record<string, ExistingChoice>) => void;
  /** Import nothing. */
  onCancel: () => void;
}

const CHOICES: { value: ExistingChoice; label: string }[] = [
  { value: "copy", label: "Add as copy" },
  { value: "skip", label: "Skip" },
  { value: "replace", label: "Replace" },
];

const options = (testid: string): RadioGroupOption[] =>
  CHOICES.map(({ value, label }) => ({ value, label, "data-testid": `${testid}-${value}` }));

/** Every name with today's choice: a copy, so nothing is overwritten. */
const copies = (conflicts: readonly ImportConflict[]): Record<string, ExistingChoice> =>
  Object.fromEntries(conflicts.map(({ name }) => [name, "copy"]));

/**
 * The state of one choice in the row for all of them (#6733): checked while every
 * row has it, mixed while only some do, unchecked while none does.
 */
export function allState(
  picked: readonly ExistingChoice[],
  choice: ExistingChoice
): CheckboxChecked {
  const count = picked.filter((p) => p === choice).length;
  if (count === 0) return false;
  return count === picked.length ? true : "indeterminate";
}

/** What Replace overwrites, before anything is saved; `null` when nothing is replaced. */
export function replaceNote(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const quoted = joinWords(names.map((name) => `“${name}”`));
  const one = names.length === 1;
  return (
    `Replace overwrites ${quoted} in your library with the ${one ? "one" : "ones"} in the ` +
    `file. This cannot be undone. ${one ? "Its" : "Their"} triggers are off until you turn ` +
    "them on."
  );
}

/**
 * Asks, before an import saves anything, what to do with the automations of the
 * file that are already in the library (#6224): add each as a copy (chosen), skip
 * it, or replace the one there. One row per name, and one for all of them.
 */
export function AutomationImportChoiceDialog({
  conflicts,
  onImport,
  onCancel,
}: AutomationImportChoiceDialogProps) {
  // Keep the rows while the dialog fades out.
  const [shown, setShown] = useState(conflicts ?? []);
  const [choices, setChoices] = useState<Record<string, ExistingChoice>>({});
  useEffect(() => {
    if (!conflicts) return;
    setShown(conflicts);
    setChoices(copies(conflicts));
  }, [conflicts]);
  const rows = conflicts ?? shown;
  const choiceOf = (name: string): ExistingChoice => choices[name] ?? "copy";
  // The row for all of them: each choice is checked, mixed or unchecked (#6733).
  const picked = rows.map(({ name }) => choiceOf(name));
  const setAll = (choice: ExistingChoice) =>
    setChoices(Object.fromEntries(rows.map(({ name }) => [name, choice])));
  const replaced = rows.filter(({ name }) => choiceOf(name) === "replace").map((c) => c.name);
  const note = replaceNote(replaced);
  const title =
    rows.length === 1
      ? `“${rows[0].name}” is already in your library`
      : `${rows.length} automations are already in your library`;

  return (
    <Modal
      open={conflicts !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={title}
      size="md"
      data-testid="automation-import-choice-dialog"
      footer={
        <>
          <Button
            variant="secondary"
            onClick={onCancel}
            data-testid="automation-import-choice-cancel"
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => onImport({ ...copies(rows), ...choices })}
            data-testid="automation-import-choice-confirm"
          >
            {replaced.length > 0 ? "Import and replace" : "Import"}
          </Button>
        </>
      }
    >
      <p className="automation-import__summary">
        Choose what to do with {rows.length === 1 ? "it" : "each one"}. A copy gets “(imported)” in
        its name. Nothing is saved until you import.
      </p>
      <ul className="automation-import">
        {rows.length > 1 && (
          <li className="automation-import-choice__row">
            <strong id="automation-import-choice-all-label">All of them</strong>
            <div
              role="group"
              className="automation-import-choice__all"
              aria-labelledby="automation-import-choice-all-label"
              data-testid="automation-import-choice-all"
            >
              {CHOICES.map(({ value, label }) => (
                <label key={value} className="automation-import-choice__all-option">
                  <Checkbox
                    checked={allState(picked, value)}
                    // Checking sets every row; unchecking goes back to a copy for all.
                    onCheckedChange={(checked) => setAll(checked ? value : "copy")}
                    data-testid={`automation-import-choice-all-${value}`}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </li>
        )}
        {rows.map(({ name }, i) => (
          <li key={name} className="automation-import-choice__row">
            <strong id={`automation-import-choice-label-${i}`}>{name}</strong>
            <RadioGroup
              value={choiceOf(name)}
              onValueChange={(value) =>
                setChoices((current) => ({ ...current, [name]: value as ExistingChoice }))
              }
              options={options(`automation-import-choice-${name}`)}
              orientation="horizontal"
              aria-labelledby={`automation-import-choice-label-${i}`}
              data-testid={`automation-import-choice-${name}`}
            />
          </li>
        ))}
      </ul>
      {note && (
        <p
          className="automation-import-choice__note"
          role="note"
          data-testid="automation-import-choice-replace-note"
        >
          {note}
        </p>
      )}
    </Modal>
  );
}
