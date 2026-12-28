import "@/utils/monacoEnvironment";
import { DiffEditor } from "@monaco-editor/react";
import { FileEdit, RotateCcw } from "lucide-react";
import type { editor as MonacoEditor } from "monaco-editor";
import { useCallback, useEffect, useRef } from "react";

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

/** The diff editor and the two text models it shows, captured on mount. */
interface MountedDiff {
  editor: MonacoEditor.IStandaloneDiffEditor;
  models: MonacoEditor.IDiffEditorModel | null;
}

/**
 * Release a diff editor's text models in the order Monaco requires: reset the
 * widget's model first, then dispose the models.
 *
 * `@monaco-editor/react`'s own unmount disposes the models before the widget,
 * which Monaco reports as "TextModel got disposed before DiffEditorWidget model
 * got reset" and which also rejects the in-flight diff ("no diff result
 * available"). The dialog therefore keeps the models from the wrapper and
 * releases them here. Resetting a widget the wrapper already disposed is
 * harmless, so the order of the two unmounts does not matter.
 */
export function releaseDiffModels(mounted: MountedDiff | null): void {
  if (!mounted) return;
  try {
    mounted.editor.setModel(null);
  } catch {
    // The wrapper disposed the widget first; its model listeners are gone.
  }
  mounted.models?.original.dispose();
  mounted.models?.modified.dispose();
}

/** Props for {@link CompareDiff}. */
interface CompareDiffProps {
  theirs: string;
  yours: string;
  language?: string;
  theme: string;
}

/** Monaco's diff editor, unmounted without disposing a model it still shows. */
function CompareDiff({ theirs, yours, language, theme }: CompareDiffProps) {
  // The same font as the editor beside it (#8719).
  const editorFont = useEditorFontOptions();
  const mountedRef = useRef<MountedDiff | null>(null);
  const handleMount = useCallback((diffEditor: MonacoEditor.IStandaloneDiffEditor) => {
    mountedRef.current = { editor: diffEditor, models: diffEditor.getModel() };
  }, []);
  useEffect(
    () => () => {
      releaseDiffModels(mountedRef.current);
      mountedRef.current = null;
    },
    []
  );
  return (
    <DiffEditor
      original={theirs}
      modified={yours}
      language={language}
      theme={theme}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      onMount={handleMount}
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
  );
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
            tooltip={`Load the version ${location.on}. Undo brings your edits back.`}
            data-testid="file-editor-compare-reload"
          >
            {`Reload from ${location.from}`}
          </Button>
          <Button
            variant="primary"
            icon={<FileEdit size={ICON_SIZE.sm} />}
            onClick={onKeep}
            tooltip={`Keep your edits; your next save writes over the version ${location.on}`}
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
          {open && <CompareDiff theirs={theirs} yours={yours} language={language} theme={theme} />}
        </div>
      </div>
    </Modal>
  );
}
