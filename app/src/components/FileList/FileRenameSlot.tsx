import { InlineRenameInput, type InlineRenameInputProps } from "@/components/ui";
import { t } from "@/i18n/catalog";
import type { FileEntry } from "@/types/connection";
import { baseNameSelectionEnd } from "@/utils/fileNameSelection";
import { isUndecodableEntry, suggestValidName } from "@/utils/undecodableName";
import "./FileList.css";

/** Props for {@link FileRenameSlot}. */
export interface FileRenameSlotProps {
  entry: FileEntry;
  /** Offset of the row's virtual slot within the scrolling list, in px. */
  top: number;
  /**
   * The list's `renamingSlot.slotRef`: the row's slot grows to this field's
   * height, so the rows below move down rather than lie under it (#10208).
   */
  slotRef: (el: HTMLElement | null) => void;
  /** The field's props from `useInlineRename().fieldFor`. */
  field: InlineRenameInputProps;
  /** The row's icon, so the field reads as the row it replaces. */
  icon: React.ReactNode;
  /** Test hook of the field. */
  testId: string;
  /** Test hook of the line under a suggested name. */
  hintTestId: string;
}

/**
 * The inline rename of a file-list row (#7911): the shared
 * `InlineRenameInput` (#7908) over the row's virtual slot. It sits *outside*
 * the listbox (#4637): a listbox may only own options, so while the rename
 * runs the row's option is not rendered and this labelled field takes its
 * place. The base name is selected, so typing keeps the extension.
 *
 * A name that is not valid UTF-8 (#7868) starts on a suggested valid name
 * (each U+FFFD run as `_`, selected) with a line that says so; submitting the
 * shown name keeps the field open and says why.
 */
export function FileRenameSlot({
  entry,
  top,
  slotRef,
  field,
  icon,
  testId,
  hintTestId,
}: FileRenameSlotProps) {
  const suggestion = isUndecodableEntry(entry) ? suggestValidName(entry.name) : null;
  return (
    <div ref={slotRef} className="file-list__rename" style={{ transform: `translateY(${top}px)` }}>
      {icon}
      <InlineRenameInput
        {...field}
        testId={testId}
        initialValue={suggestion?.name}
        selectRange={
          suggestion
            ? [suggestion.selectionStart, suggestion.selectionEnd]
            : [0, baseNameSelectionEnd(entry.name)]
        }
        hint={suggestion ? t("files.undecodableName.rename.hint") : undefined}
        hintTestId={hintTestId}
        unchangedError={suggestion ? t("files.undecodableName.rename.unchanged") : undefined}
      />
    </div>
  );
}
