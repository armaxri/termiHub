import { useEffect, useId, useState } from "react";
import { Button, Field, Input, Modal } from "@/components/ui";
import { baseNameSelectionEnd } from "@/utils/fileNameSelection";
import { isImeComposing } from "@/utils/imeComposition";
import { entryNameError } from "./paneFileOps";

/** Props for {@link PaneNameDialog}. */
export interface PaneNameDialogProps {
  open: boolean;
  /** Dialog title ("Rename “a.txt”", "New folder"). */
  title: string;
  /** The submit button's label. */
  confirmLabel: string;
  /** The name the field starts with (the entry's own name on a rename). */
  initialName: string;
  /** Names already in the folder; a clash is refused inline. */
  existingNames: readonly string[];
  onSubmit: (name: string) => void;
  onCancel: () => void;
  /** Test id prefix: `<base>`, `<base>-input`, `<base>-confirm`. */
  testIdBase: string;
}

/**
 * Asks for an entry name in a transfer-view pane (#6643): rename an entry or
 * name a new folder. The base name is pre-selected so a rename keeps the
 * extension; an invalid or clashing name is shown inline and blocks submit.
 */
export function PaneNameDialog({
  open,
  title,
  confirmLabel,
  initialName,
  existingNames,
  onSubmit,
  onCancel,
  testIdBase,
}: PaneNameDialogProps) {
  const inputId = useId();
  const [name, setName] = useState(initialName);
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (open) {
      setName(initialName);
      setTouched(false);
    }
  }, [open, initialName]);

  const current = initialName || undefined;
  const error = entryNameError(name, existingNames, current);
  const unchanged = name.trim() === current;
  const submit = () => {
    setTouched(true);
    if (error || unchanged) return;
    onSubmit(name.trim());
  };

  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onCancel();
      }}
      title={title}
      data-testid={testIdBase}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} data-testid={`${testIdBase}-cancel`}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={submit}
            disabled={(touched && !!error) || unchanged}
            data-testid={`${testIdBase}-confirm`}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <Field label="Name" htmlFor={inputId} error={touched ? error : undefined}>
        <Input
          id={inputId}
          value={name}
          autoFocus
          spellCheck={false}
          onChange={(e) => {
            setName(e.target.value);
            setTouched(true);
          }}
          onFocus={(e) => e.currentTarget.setSelectionRange(0, baseNameSelectionEnd(name))}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              submit();
            }
          }}
          data-testid={`${testIdBase}-input`}
        />
      </Field>
    </Modal>
  );
}
