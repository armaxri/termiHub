import { useState, useEffect, useCallback, useId } from "react";
import { Copy } from "lucide-react";
import { Modal, Button, Field, Input, RadioGroup } from "@/components/ui";
import { isImeComposing } from "@/utils/imeComposition";
import { utf8CopyNote } from "@/utils/fileTextProbe";

import { ICON_SIZE } from "@/components/ui/iconSize";

/**
 * Where "Save a copy" writes (#8662): a path on the remote host the tab is
 * connected to, or a file on this computer that the native Save dialog picks.
 * Either way the copy holds the editor's current text, unsaved edits included.
 */
export type SaveCopyTarget = { kind: "remote"; path: string } | { kind: "local" };

export interface SaveCopyDialogProps {
  /** Whether the dialog is open (controlled). */
  open: boolean;
  /**
   * Suggested initial remote path, pre-filled to a likely-writable destination
   * that does not name an existing file of the user's (see
   * {@link suggestedSaveCopyPath}). Stays fully editable (#1535, #8662).
   */
  defaultPath: string;
  /** The remote host's name for the "On <host>" choice; a generic label when unknown. */
  hostName?: string | null;
  /**
   * The file's own encoding when it is not UTF-8 (#10305): the copy is written
   * as UTF-8, so the dialog says so. Absent for a UTF-8 file.
   */
  sourceEncoding?: string | null;
  /** True while the parent writes the copy (drives the pending state). */
  busy?: boolean;
  /** Confirm with the chosen destination (a remote path is trimmed and non-empty). */
  onSubmit: (target: SaveCopyTarget) => void;
  /** Cancel / dismiss without saving. */
  onCancel: () => void;
}

/** The visible explanation: what the copy holds and what stays untouched (#8662). */
export const SAVE_COPY_EXPLANATION =
  "Your current text, including unsaved changes, is written to a new file. " +
  "The file you opened stays as it is.";

/**
 * The one "Save a copy" flow of the file editor (#1330, #8662). Offered for
 * every remote tab whose session can write a copy: the user picks the
 * destination — a path on the remote host, or a file on this computer — and
 * the parent writes the current buffer there. An existing remote file is never
 * replaced without the parent's Replace prompt.
 *
 * Composed entirely from shared UI primitives (Modal / RadioGroup / Field /
 * Input / Button); the choice is handed straight back via {@link onSubmit}.
 */
export function SaveCopyDialog({
  open,
  defaultPath,
  hostName,
  sourceEncoding,
  busy = false,
  onSubmit,
  onCancel,
}: SaveCopyDialogProps) {
  const [path, setPath] = useState(defaultPath);
  const [where, setWhere] = useState<SaveCopyTarget["kind"]>("remote");
  const explanationId = useId();

  // Reset the field and the destination whenever the dialog (re)opens.
  useEffect(() => {
    if (open) {
      setPath(defaultPath);
      setWhere("remote");
    }
  }, [open, defaultPath]);

  const trimmed = path.trim();
  const remote = where === "remote";
  const canSubmit = !busy && (!remote || trimmed !== "");

  const handleSubmit = useCallback(() => {
    if (!canSubmit) return;
    onSubmit(remote ? { kind: "remote", path: trimmed } : { kind: "local" });
  }, [canSubmit, remote, trimmed, onSubmit]);

  // Enter submits from the path field only (#8651): one wiring, so one press
  // starts one write.
  const handleFieldKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === "Enter") {
        e.preventDefault();
        handleSubmit();
      }
    },
    [handleSubmit]
  );

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      title="Save a copy"
      describedById={explanationId}
      data-testid="save-copy-dialog"
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} data-testid="save-copy-cancel">
            Cancel
          </Button>
          <Button
            variant="primary"
            icon={<Copy size={ICON_SIZE.sm} />}
            onClick={handleSubmit}
            disabled={!canSubmit}
            data-testid="save-copy-submit"
          >
            {busy ? "Saving…" : remote ? "Save a copy" : "Choose location…"}
          </Button>
        </>
      }
    >
      <div className="ui-dialog-sections">
        <p id={explanationId} data-testid="save-copy-explanation">
          {SAVE_COPY_EXPLANATION}
        </p>
        {sourceEncoding && <p data-testid="save-copy-encoding">{utf8CopyNote(sourceEncoding)}</p>}
        <Field label="Save to">
          <RadioGroup
            value={where}
            onValueChange={(v) => setWhere(v === "local" ? "local" : "remote")}
            disabled={busy}
            data-testid="save-copy-destination"
            options={[
              {
                value: "remote",
                label: hostName ? `On ${hostName}` : "On the remote host",
                "data-testid": "save-copy-dest-remote",
              },
              {
                value: "local",
                label: "On this computer",
                "data-testid": "save-copy-dest-local",
              },
            ]}
          />
        </Field>
        {remote ? (
          <Field label="Destination path" htmlFor="save-copy-path">
            <Input
              id="save-copy-path"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              // Enter is handled here only, never also on the Modal (#8651).
              onKeyDown={handleFieldKeyDown}
              placeholder="/writable/path/to/copy"
              autoFocus
              disabled={busy}
              data-testid="save-copy-input"
            />
          </Field>
        ) : (
          <p data-testid="save-copy-local-hint">You choose the folder and name next.</p>
        )}
      </div>
    </Modal>
  );
}
