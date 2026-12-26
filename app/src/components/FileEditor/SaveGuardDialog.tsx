import { ConfirmDialog } from "@/components/ui";

import type { FileLocation } from "./externalChange";

/** Why a Save stops to ask (#8663). */
export type SaveGuardKind = "conflict" | "gone";

/** Props for {@link SaveGuardDialog}. */
export interface SaveGuardDialogProps {
  /** The open question, or `null` when none is open. */
  kind: SaveGuardKind | null;
  /** The open file's name. */
  fileName: string;
  /** Where the file lives: "on disk" or "on <host>". */
  location: FileLocation;
  /** Write anyway: over the other change, or re-creating the file. */
  onSave: () => Promise<void>;
  /** Conflict only: load the other version instead. */
  onReload: () => void;
  /** Conflict only: show your text next to the other version. */
  onCompare: () => void;
  /** Gone only: write the text to another file instead. */
  onSaveCopy: () => void;
  /** Close the question without saving. */
  onCancel: () => void;
}

/**
 * The question a Save asks when it cannot simply write (#8663): the file
 * changed outside the editor (Overwrite, Reload, Compare) or was deleted or
 * moved (Re-create, Save a copy). A Save is never refused silently and never
 * writes over the other change unasked. Enter never confirms.
 */
export function SaveGuardDialog({
  kind,
  fileName,
  location,
  onSave,
  onReload,
  onCompare,
  onSaveCopy,
  onCancel,
}: SaveGuardDialogProps) {
  if (kind === "gone") {
    return (
      <ConfirmDialog
        confirmVariant="primary"
        open
        variant="warn"
        title={`Re-create ${fileName}?`}
        message={
          <p>
            {fileName} was deleted or moved {location.on}. Saving creates it again with your text.
          </p>
        }
        confirmLabel="Re-create"
        confirmOnEnter={false}
        alternateAction={{ label: "Save a copy…", onClick: onSaveCopy }}
        onConfirm={onSave}
        onCancel={onCancel}
        testIdBase="file-editor-gone-save"
        data-testid="file-editor-gone-save-dialog"
      />
    );
  }
  return (
    <ConfirmDialog
      open={kind === "conflict"}
      variant="warn"
      title={`${fileName} changed ${location.on}`}
      message={
        <p>
          The file changed {location.on} after you opened or last saved it. Overwrite replaces that
          version with your text; Compare shows both first.
        </p>
      }
      confirmLabel="Overwrite"
      confirmVariant="danger"
      confirmOnEnter={false}
      alternateAction={{ label: `Reload from ${location.from}`, onClick: onReload }}
      secondaryActions={[
        { label: "Compare", onClick: onCompare, testId: "file-editor-conflict-save-compare" },
      ]}
      onConfirm={onSave}
      onCancel={onCancel}
      size="lg"
      testIdBase="file-editor-conflict-save"
      data-testid="file-editor-conflict-save-dialog"
    />
  );
}
