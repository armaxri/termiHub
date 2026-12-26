import { Copy, MoveRight, FileInput } from "lucide-react";
import type { FileEntry } from "@/types/connection";
import { describeEntries, type FileTransferOperation } from "@/utils/fileDragMove";
import { quoteName } from "@/utils/joinWords";
import { displayAddress } from "@/utils/rawPath";
import { getBasename } from "@/utils/paths";
import { isMac } from "@/utils/platform";
import { BLOCKED_GLYPH } from "@/components/Sidebar/wordMark";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { FileDropData } from "./fileListDnd";

/** What releasing a file drag does where the pointer is (#8932). */
export type FileDragChipTarget =
  /** Not over anything that takes the drop. */
  | { kind: "none" }
  /** Over a folder: the rows are moved or copied into `name`. */
  | { kind: "folder"; name: string }
  /** Over a terminal: the rows' paths are typed into `name`. */
  | { kind: "terminal"; name: string }
  /** Over a target that refuses the drop, with the reason. */
  | { kind: "refused"; hint: string };

/** The name of the folder a drop target lands in, for the chip. */
export function fileDropTargetName(drop: FileDropData): string {
  if (drop.destEntry) return drop.destEntry.name;
  const shown = displayAddress(drop.destDir);
  return getBasename(shown) || shown;
}

/** The chip's words for a drag of `entries` as `operation` onto `target`. */
export function fileDragChipText(
  entries: FileEntry[],
  operation: FileTransferOperation,
  target: FileDragChipTarget
): string {
  const verb = operation === "copy" ? "Copy" : "Move";
  switch (target.kind) {
    case "refused":
      return target.hint;
    case "folder":
      return `${verb} ${describeEntries(entries)} into ${quoteName(target.name)}`;
    case "terminal":
      return `Type the ${entries.length === 1 ? "path" : "paths"} of ${describeEntries(
        entries
      )} into ${quoteName(target.name)}`;
    case "none":
      return `Drop on a folder to ${operation}`;
  }
}

/** Props for {@link FileDragChip}. */
export interface FileDragChipProps {
  entries: FileEntry[];
  operation: FileTransferOperation;
  target: FileDragChipTarget;
  /** Show the "Alt: copy" hint (Option on macOS) while the drag moves. */
  copyHint?: boolean;
  testId: string;
}

/**
 * The refused chip: the "no" sign and why the drop is refused (#8317). The
 * drag chip shows it over a refusing target, and the File browser's OS-drop
 * overlay shows it while changes are unavailable (#8997).
 */
export function FileDropRefusal({ hint, testId }: { hint: string; testId: string }) {
  return (
    <div
      className="ui-drag-preview ui-drag-preview--refused"
      data-testid={testId}
      data-refused="true"
    >
      <BLOCKED_GLYPH size={ICON_SIZE.xs} aria-hidden="true" />
      <span>{hint}</span>
    </div>
  );
}

/**
 * The chip under the pointer of a file-row drag, one for the File browser and
 * the Transfer panes (#8932): it says what releasing does there — "Move
 * “notes.md” into “projects”", the path typed into a terminal, a dimmed
 * "Drop on a folder to move" over nothing — or, over a target that refuses
 * the drop, the refusal and its reason with the "no" sign (#8317).
 */
export function FileDragChip({
  entries,
  operation,
  target,
  copyHint = false,
  testId,
}: FileDragChipProps) {
  if (target.kind === "refused") return <FileDropRefusal hint={target.hint} testId={testId} />;
  const text = fileDragChipText(entries, operation, target);
  const icon =
    target.kind === "terminal" ? (
      <FileInput size={ICON_SIZE.xs} />
    ) : operation === "copy" ? (
      <Copy size={ICON_SIZE.xs} />
    ) : (
      <MoveRight size={ICON_SIZE.xs} />
    );
  const showHint = copyHint && operation === "move" && target.kind !== "terminal";
  return (
    <div
      className={`ui-drag-preview${target.kind === "none" ? " ui-drag-preview--idle" : ""}`}
      data-testid={testId}
      data-target={target.kind}
    >
      {icon}
      <span data-testid={`${testId}-label`}>{text}</span>
      {showHint && (
        <span className="ui-drag-preview__hint" data-testid={`${testId}-copy-hint`}>
          {isMac() ? "Option" : "Alt"}: copy
        </span>
      )}
    </div>
  );
}
