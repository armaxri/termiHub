import { InlineRenameInput } from "@/components/ui";
import "./FileList.css";

/** What a new entry is: a file or a folder. */
export type FileNewEntryKind = "file" | "folder";

/** Props for {@link FileNewEntrySlot}. */
export interface FileNewEntrySlotProps {
  kind: FileNewEntryKind;
  /** The new entry's glyph, so the field reads as the row it becomes. */
  icon: React.ReactNode;
  /** Why a name cannot be used here (`entryNameError`), or `null`. */
  validate: (name: string) => string | null;
  /**
   * Create the entry. Resolve to `null` once it exists, or to a message that
   * says why it was refused: the field stays open on the typed name with the
   * message under it.
   */
  onCreate: (name: string) => Promise<string | null>;
  /** The field is done: the entry was created, or the user left it. */
  onClose: () => void;
  /**
   * The entry named `name` was created: pass the list's `reveal`, so the new
   * row is selected and scrolled into view once the listing has it (#8931).
   */
  onCreated?: (name: string) => void;
  /** Test hook of the field. */
  testId: string;
}

/**
 * The name field of a new file or folder (#8803): an inline row at the top of
 * the file list, built on the same `InlineRenameInput` as a rename, in the
 * sidebar File browser and the transfer panes alike. Enter or leaving the
 * field creates, Escape cancels. A refused name keeps the field and what was
 * typed, with the reason under it. The created entry becomes the list's
 * selected row, scrolled into view (`onCreated`, #8931).
 */
export function FileNewEntrySlot({
  kind,
  icon,
  validate,
  onCreate,
  onClose,
  onCreated,
  testId,
}: FileNewEntrySlotProps) {
  return (
    <div className="file-list__new-entry" data-testid={`${testId}-row`}>
      {icon}
      <InlineRenameInput
        initialName=""
        ariaLabel={kind === "folder" ? "New folder name" : "New file name"}
        validate={validate}
        onConfirm={async (name) => {
          const problem = await onCreate(name);
          if (problem === null) {
            onCreated?.(name);
            onClose();
          }
          return problem;
        }}
        onCancel={() => onClose()}
        testId={testId}
      />
    </div>
  );
}
