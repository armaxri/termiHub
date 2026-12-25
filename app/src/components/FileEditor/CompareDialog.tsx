import { DiffEditor } from "@monaco-editor/react";
import { FileEdit, RotateCcw } from "lucide-react";

import { Button, Modal } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

import { useEditorFontOptions } from "./editorFont";
import type { FileLocation } from "./externalChange";

/** Props for {@link CompareDialog}. */
export interface CompareDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** The open file's name, for the title. */
  fileName: string;
  /** Where the other version lives: "on disk" or "on <host>". */
  location: FileLocation;
  /** The other version (left). */
  theirs: string;
  /** Your buffer, unsaved edits included (right). */
  yours: string;
  /** Monaco language id of the file; plain text when unknown. */
  language?: string;
  /** Monaco theme name. */
  theme: string;
  /** Load the other version into the editor. */
  onReload: () => void;
  /** Keep your edits and dismiss the conflict. */
  onKeep: () => void;
  /** Close the dialog without deciding. */
  onClose: () => void;
}

/**
 * Your text against the version that changed outside the editor (#8663), in
 * Monaco's diff editor: theirs on the left, yours on the right, both read-only.
 * The footer resolves the conflict the same two ways the banner does.
 */
export function CompareDialog({
  open,
  fileName,
  location,
  theirs,
  yours,
  language,
  theme,
  onReload,
  onKeep,
  onClose,
}: CompareDialogProps) {
  // The same font as the editor beside it (#8719).
  const editorFont = useEditorFontOptions();
  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => !isOpen && onClose()}
      title={`Compare ${fileName}`}
      description={`The version ${location.on} on the left, your text on the right.`}
      size="full"
      data-testid="file-editor-compare-dialog"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} data-testid="file-editor-compare-close">
            Close
          </Button>
          <Button
            variant="secondary"
            icon={<RotateCcw size={ICON_SIZE.sm} />}
            onClick={onReload}
            title={`Load the version ${location.on}. Undo brings your edits back.`}
            data-testid="file-editor-compare-reload"
          >
            {`Reload from ${location.from}`}
          </Button>
          <Button
            variant="primary"
            icon={<FileEdit size={ICON_SIZE.sm} />}
            onClick={onKeep}
            title={`Keep your edits; your next save writes over the version ${location.on}`}
            data-testid="file-editor-compare-keep"
          >
            Keep my changes
          </Button>
        </>
      }
    >
      <div className="file-editor__compare">
        <div className="file-editor__compare-labels" aria-hidden="true">
          <span>{`Version ${location.on}`}</span>
          <span>Your text</span>
        </div>
        <div className="file-editor__compare-diff">
          {open && (
            <DiffEditor
              original={theirs}
              modified={yours}
              language={language}
              theme={theme}
              options={{
                readOnly: true,
                originalEditable: false,
                renderSideBySide: true,
                automaticLayout: true,
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                ...editorFont,
              }}
            />
          )}
        </div>
      </div>
    </Modal>
  );
}
