import "@/utils/monacoEnvironment";
import { DiffEditor } from "@monaco-editor/react";
import { FileEdit, RotateCcw } from "lucide-react";
import type { editor as MonacoEditor } from "monaco-editor";
import { useCallback, useEffect, useRef } from "react";

import { Button, Modal } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useElementWidth } from "@/hooks/useElementWidth";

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
 * The widest diff, in CSS pixels, that shows one inline column instead of two
 * side by side (#10120). Monaco's own default breakpoint; the dialog applies it
 * itself, so its headers and description always match the layout drawn.
 */
export const COMPARE_INLINE_BREAKPOINT = 900;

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
  /** One inline column instead of two side by side. */
  inline: boolean;
}

/** Monaco's diff editor, unmounted without disposing a model it still shows. */
function CompareDiff({ theirs, yours, language, theme, inline }: CompareDiffProps) {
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
        // The dialog picks the layout, never Monaco on its own (#10120).
        renderSideBySide: !inline,
        useInlineViewWhenSpaceIsLimited: false,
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
 * Narrower than {@link COMPARE_INLINE_BREAKPOINT} it shows one inline column,
 * with one header and wording to match (#10120). The footer resolves the
 * conflict the same two ways the banner does.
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
  // No width yet (no layout) keeps the two columns, Monaco's widest view.
  const [measureRef, width] = useElementWidth<HTMLDivElement>();
  const inline = width !== null && width <= COMPARE_INLINE_BREAKPOINT;
  const description = inline
    ? `Removed lines are the version ${location.on}, added lines are your text.`
    : `The version ${location.on} on the left, your text on the right.`;
  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => !isOpen && onClose()}
      title={`Compare ${fileName}`}
      description={description}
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
      <div className="file-editor__compare" ref={measureRef}>
        <div
          className={`file-editor__compare-labels${inline ? " file-editor__compare-labels--inline" : ""}`}
          aria-hidden="true"
        >
          {inline ? (
            <span>{description}</span>
          ) : (
            <>
              <span>{`Version ${location.on}`}</span>
              <span>Your text</span>
            </>
          )}
        </div>
        <div className="file-editor__compare-diff">
          {open && (
            <CompareDiff
              theirs={theirs}
              yours={yours}
              language={language}
              theme={theme}
              inline={inline}
            />
          )}
        </div>
      </div>
    </Modal>
  );
}
