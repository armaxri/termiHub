import { useEffect, useState } from "react";
import { BreakableToken, Callout, ConfirmDialog, RadioGroup } from "@/components/ui";
import { tf } from "@/i18n/catalog";
import {
  isBatchConflict,
  isWriteConflict,
  type FileBatchAnswer,
  type PendingFileBatchConflict,
  type PendingFileConflict,
  type PendingFileMoveConflict,
  type PendingFileWriteConflict,
} from "@/hooks/useFileMoveTransfer";
import { FileConflictDetails } from "./FileConflictDetails";
import { FileDialogPath } from "./FileDialogPath";
import "./FileMoveConflictDialog.css";
import { quoteName } from "@/utils/joinWords";
import { getBasename } from "@/utils/paths";

interface FileMoveConflictDialogProps {
  /** The move/copy or rename/upload/New File awaiting confirmation, or `null` when closed. */
  pending: PendingFileConflict | null;
  /** Proceed, replacing the conflicting names. */
  onConfirm: () => void | Promise<void>;
  /**
   * Write the pending upload under its free name instead ("Keep both",
   * #5157). Only offered when the pending request carries a `keepBothName`.
   */
  onKeepBoth?: () => void | Promise<void>;
  /** Abandon (skip) the request. */
  onCancel: () => void;
  /**
   * Answer a multi-file batch question or one of its per-file prompts
   * (#6521). Required for those prompts to offer their batch choices.
   */
  onBatchAnswer?: (answer: FileBatchAnswer) => void;
}

/** Summarise the conflicting names ("a.txt", "a.txt, b.txt", "a.txt and 4 more"). */
function conflictSummary(names: string[]): string {
  if (names.length <= 3) return names.map((n) => quoteName(n)).join(", ");
  return `${names
    .slice(0, 3)
    .map((n) => quoteName(n))
    .join(", ")} and ${names.length - 3} more`;
}

/**
 * The destination folder as the question's sentence names it: its name only,
 * quoted ("“transfer”"), so a deep path never buries the file name and the
 * choice (#10185). The full path sits on its own line under the sentence
 * ({@link ConflictPath}).
 */
function folderOf(destDir: string): string {
  return quoteName(getBasename(destDir));
}

/**
 * The destination folder's full path, once, on its own line under the
 * question (#10185): the Owner, Permissions and Symlink dialogs' shared path
 * line, cut in its middle and named in full in the tooltip.
 */
function ConflictPath({ destDir }: { destDir: string | undefined }) {
  if (!destDir) return null;
  return (
    <FileDialogPath
      path={destDir}
      className="file-move-conflict__path"
      data-testid="file-move-conflict-path"
    />
  );
}

/** The dialog's verb ("Move", "Paste", "Rename", "Upload", "Download", "Create"). */
function conflictVerb(pending: PendingFileConflict | null): string {
  if (isWriteConflict(pending) || isBatchConflict(pending)) return pending.verb;
  return pending?.fromClipboard ? "Paste" : pending?.operation === "copy" ? "Copy" : "Move";
}

/**
 * What a folder copied onto a folder of the same name does (#9132): it merges,
 * so only the files inside with the same name are replaced. `replaced` is how
 * many those are (#9154), or `null`/absent when they could not be counted.
 */
function mergeNote(count: number, replaced?: number | null): string {
  if (replaced === 0) return "No files inside have the same name, so nothing is replaced.";
  if (typeof replaced === "number") {
    return `${replaced} ${replaced === 1 ? "file" : "files"} with the same name will be replaced; other files there stay.`;
  }
  return `Files with the same name inside ${count === 1 ? "it" : "them"} will be replaced; other files there stay.`;
}

/**
 * The confirm button's look: the danger one only when something is replaced
 * — or may be, when the merge could not be counted (#9154).
 */
function replaceVariant(replaces: boolean): "danger" | "primary" {
  return replaces ? "danger" : "primary";
}

/** Whether a single-entry prompt is a folder merge (#9132) rather than a replace. */
function isMerge(pending: PendingFileWriteConflict): boolean {
  return !!pending.mergesFolder && pending.conflicts !== null;
}

/** Whether a single-entry prompt is a rename onto a folder (#9154), which fails. */
function isBlockedRename(pending: PendingFileWriteConflict): boolean {
  return !!pending.blocked && pending.conflicts !== null;
}

/** The title of a rename / upload / New File prompt. */
function writeTitle(pending: PendingFileWriteConflict): string {
  if (isBlockedRename(pending))
    return `Can\u2019t rename onto the folder ${quoteName(pending.name)}`;
  return isMerge(pending)
    ? `Merge into ${quoteName(pending.name)}?`
    : `${pending.verb} and replace?`;
}

/** The confirm label of a rename / upload / New File prompt. */
function writeConfirmLabel(pending: PendingFileWriteConflict): string {
  if (isBlockedRename(pending)) return pending.verb;
  return isMerge(pending) ? "Merge" : `${pending.verb} and replace`;
}

/** The body of a rename / upload / New File prompt (#5157). */
function writeMessage(pending: PendingFileWriteConflict): string {
  if (pending.conflicts === null) {
    return `Could not check ${folderOf(pending.destDir)} for existing items. ${pending.verb} ${quoteName(pending.name)} anyway? An item with the same name will be replaced.`;
  }
  if (isBlockedRename(pending)) {
    return `${quoteName(pending.name)} already exists in ${folderOf(pending.destDir)} as a folder. A rename can\u2019t replace or merge into a folder, so nothing would change. Choose another name.`;
  }
  const keepBoth = pending.keepBothName
    ? ` or keep both as ${quoteName(pending.keepBothName)}`
    : "";
  if (isMerge(pending)) {
    return `${quoteName(pending.name)} already exists in ${folderOf(pending.destDir)}. Merge into it${keepBoth}? ${mergeNote(1, pending.replacedInside)}`;
  }
  return `${quoteName(pending.name)} already exists in ${folderOf(pending.destDir)}. Replace it${keepBoth}?`;
}

/**
 * The warning a replace that can only write the file in place carries
 * (#9214), or `null` when the backend swaps files safely or could not tell.
 */
function inPlaceWarning(pending: PendingFileWriteConflict | null): string | null {
  if (!pending?.inPlace || pending.conflicts === null) return null;
  if (isMerge(pending) || isBlockedRename(pending)) return null;
  return tf("transfer.conflict.inPlace.one", {
    verb: pending.verb.toLowerCase(),
    name: quoteName(pending.name),
  });
}

/**
 * The multi-file question's in-place warning (#9741): its "replace" choice
 * writes the clashing files in place, or `null` when the server swaps files
 * safely, could not tell, or the destination could not be listed.
 */
function batchInPlaceWarning(pending: PendingFileBatchConflict | null): string | null {
  if (!pending?.inPlace || pending.conflicts === null) return null;
  return tf("transfer.conflict.inPlace", { verb: pending.verb.toLowerCase() });
}

/**
 * The in-place warning (#9214) under a prompt's message, when there is one:
 * the shared warning `Callout` (#9741), the same in every conflict prompt.
 */
function InPlaceWarning({ warning }: { warning: string | null }) {
  if (!warning) return null;
  return (
    <Callout
      tone="warning"
      className="file-move-conflict__callout"
      data-testid="file-move-conflict-in-place"
    >
      {warning}
    </Callout>
  );
}

/** Whether confirming a single-entry prompt replaces anything (#9154). */
function writeReplaces(pending: PendingFileWriteConflict): boolean {
  return !(isMerge(pending) && pending.replacedInside === 0);
}

/** The wording of a dialog, and how its confirm button looks and works. */
interface Wording {
  title: string;
  message: string;
  confirmLabel: string;
  /** Whether confirming replaces something (#9154): the danger button. */
  replaces: boolean;
  /** Why confirming cannot work (#9154): the button is then disabled. */
  blockedReason?: string;
}

/** Why a move or rename onto an existing folder cannot be confirmed (#9154). */
const BLOCKED_REASON = "A folder of the same name is in the way";

/**
 * A move onto an existing folder of the same name (#9154). The move renames
 * in one step, and local, SFTP and FTP all refuse that onto a folder: it
 * neither replaces nor merges, so the dialog says so and cannot confirm.
 */
function blockedMoveWording(blocked: string[], destDir: string, verb: string): Wording {
  const one = blocked.length === 1;
  return {
    title: one
      ? `Can\u2019t move onto the folder ${quoteName(blocked[0])}`
      : "Can\u2019t move onto existing folders",
    message: `${conflictSummary(blocked)} already ${one ? "exists" : "exist"} in ${folderOf(destDir)} as ${
      one ? "a folder" : "folders"
    }. A move can\u2019t replace or merge into a folder of the same name, so nothing would move. Rename ${
      one ? "it" : "them"
    } first, or copy instead to merge.`,
    confirmLabel: verb,
    replaces: false,
    blockedReason: BLOCKED_REASON,
  };
}

/**
 * The title, body and confirm label of a move / copy / paste prompt. A copy
 * whose conflicts include folders says those merge (#9132).
 */
function transferWording(pending: PendingFileMoveConflict, verb: string): Wording {
  const replace = {
    title: `${verb} and replace?`,
    confirmLabel: `${verb} and replace`,
    replaces: true,
  };
  const { conflicts, destDir } = pending;
  if (conflicts === null) {
    return {
      ...replace,
      message: `Could not check ${folderOf(destDir)} for existing items. ${verb} anyway? Items with the same name will be replaced.`,
    };
  }
  const exist = `${conflictSummary(conflicts)} already ${
    conflicts.length === 1 ? "exists" : "exist"
  } in ${folderOf(destDir)}.`;
  if (pending.blocked?.length) return blockedMoveWording(pending.blocked, destDir, verb);
  const folders = pending.folders ?? [];
  const replaced = pending.replacedInside;
  if (folders.length === 0) {
    return { ...replace, message: `${exist} Replace ${conflicts.length === 1 ? "it" : "them"}?` };
  }
  if (folders.length >= conflicts.length) {
    return {
      title:
        conflicts.length === 1 ? `Merge into ${quoteName(conflicts[0])}?` : "Merge into folders?",
      message: `${exist} Merge into ${conflicts.length === 1 ? "it" : "them"}? ${mergeNote(conflicts.length, replaced)}`,
      confirmLabel: "Merge",
      replaces: replaced !== 0,
    };
  }
  const inside =
    typeof replaced === "number"
      ? mergeNote(folders.length, replaced)
      : "Files with the same name inside those folders will be replaced; other files there stay.";
  return {
    title: "Replace files and merge folders?",
    message: `${exist} Replace the files and merge into the folders (${conflictSummary(folders)})? ${inside}`,
    confirmLabel: "Replace and merge",
    replaces: true,
  };
}

/**
 * A dialog body that wraps its long paths at their joints (#8039): a
 * destination path never pushes the dialog into a sideways scroll.
 */
function wrapped(message: string) {
  return message ? <BreakableToken text={message} /> : "";
}

/** Whether the request's cancel only leaves this item out ("Skip"). */
function cancelSkips(write: PendingFileWriteConflict | null): boolean {
  return write?.verb === "Upload" || write?.verb === "Copy" || write?.verb === "Download";
}

type BatchChoice = "skip" | "keepBoth" | "replace" | "perItem";

/**
 * Which existing names the batch's "replace" choice merges into (#9132):
 * `none` (all files, replaced), `all` (all folders, merged) or `some`.
 */
type BatchMerge = "none" | "all" | "some";

function batchMerge(pending: PendingFileBatchConflict | null): BatchMerge {
  const folders = pending?.folders?.length ?? 0;
  if (folders === 0) return "none";
  return folders >= (pending?.conflicts?.length ?? 0) ? "all" : "some";
}

/** The batch's "replace" radio label: replace files, merge folders (#9132). */
const BATCH_REPLACE_LABEL: Record<BatchMerge, string> = {
  none: "Replace them",
  all: "Merge them",
  some: "Replace files, merge folders",
};

/**
 * The batch dialog's confirm label. When every item already exists, "Skip"
 * writes nothing, so the button says "Skip all" rather than promising an
 * upload that will not happen (#6561).
 */
function batchConfirmLabel(
  choice: BatchChoice,
  verb: string,
  allConflict: boolean,
  merge: BatchMerge
): string {
  if (choice === "replace") {
    if (merge === "all") return "Merge";
    if (merge === "some") return "Replace and merge";
    return `${verb} and replace`;
  }
  if (choice === "perItem") return "Continue";
  if (choice === "skip" && allConflict) return "Skip all";
  return verb;
}

/**
 * The one question a multi-file upload or drop asks about its existing names
 * (#6521): replace, keep both or skip them all, or choose per file.
 */
function BatchConflictDialog({
  pending,
  onAnswer,
}: {
  pending: PendingFileBatchConflict | null;
  onAnswer: (answer: FileBatchAnswer) => void;
}) {
  const [choice, setChoice] = useState<BatchChoice>("skip");
  // Each new question starts on the safe choice.
  useEffect(() => {
    if (pending) setChoice("skip");
  }, [pending]);
  const verb = pending?.verb ?? "Upload";
  const cancel = () => onAnswer({ choice: "cancel" });
  if (pending?.conflicts === null) {
    return (
      <ConfirmDialog
        open
        title={`${verb} and replace?`}
        variant="warn"
        message={wrapped(
          `Could not check ${folderOf(pending.destDir)} for existing items. ${verb} all ${pending.total} items anyway? Items with the same name will be replaced.`
        )}
        confirmLabel={`${verb} and replace`}
        confirmVariant="danger"
        cancelLabel={`Cancel ${verb.toLowerCase()}`}
        testIdBase="file-move-conflict"
        data-testid="file-move-conflict-dialog"
        onConfirm={() => onAnswer({ choice: "replace" })}
        onCancel={cancel}
      >
        <ConflictPath destDir={pending.destDir} />
      </ConfirmDialog>
    );
  }
  const conflicts = pending?.conflicts ?? [];
  const allConflict = pending !== null && conflicts.length >= pending.total;
  const merge = batchMerge(pending);
  const replaced = pending?.replacedInside;
  const mergeSentence =
    merge === "none"
      ? ""
      : typeof replaced === "number"
        ? ` Folders are merged: ${mergeNote(2, replaced)}`
        : ` Folders are merged: files with the same name inside them are replaced; other files there stay.`;
  // Merging only folders that share no file names replaces nothing (#9154).
  const replaces = choice === "replace" && !(merge === "all" && replaced === 0);
  const options = [
    { value: "skip", label: "Skip them", "data-testid": "file-batch-conflict-skip" },
    ...(pending?.allowKeepBoth
      ? [
          {
            value: "keepBoth",
            label: `Keep both (${verb.toLowerCase()} under a new name)`,
            "data-testid": "file-batch-conflict-keep-both",
          },
        ]
      : []),
    {
      value: "replace",
      label: BATCH_REPLACE_LABEL[merge],
      "data-testid": "file-batch-conflict-replace",
    },
    {
      value: "perItem",
      label: "Choose for each item",
      "data-testid": "file-batch-conflict-per-item",
    },
  ];
  return (
    <ConfirmDialog
      open={pending !== null}
      title="Some items already exist"
      variant="warn"
      message={wrapped(
        pending
          ? `${conflicts.length} of ${pending.total} items already exist in ${folderOf(pending.destDir)}: ${conflictSummary(conflicts)}.${mergeSentence}`
          : ""
      )}
      confirmLabel={batchConfirmLabel(choice, verb, allConflict, merge)}
      confirmVariant={replaceVariant(replaces)}
      cancelLabel={`Cancel ${verb.toLowerCase()}`}
      testIdBase="file-move-conflict"
      data-testid="file-move-conflict-dialog"
      onConfirm={() => onAnswer({ choice })}
      onCancel={cancel}
    >
      <ConflictPath destDir={pending?.destDir} />
      <InPlaceWarning warning={batchInPlaceWarning(pending)} />
      <RadioGroup
        className="file-move-conflict__choices"
        aria-label="Items that already exist"
        value={choice}
        onValueChange={(v) => setChoice(v as BatchChoice)}
        options={options}
      />
    </ConfirmDialog>
  );
}

/**
 * One per-file prompt of a multi-file batch (#6521): which conflict of how
 * many, Skip / Keep both / Replace, "Do the same for the rest", and a cancel
 * that stops the remaining files.
 */
function BatchItemConflictDialog({
  pending,
  onAnswer,
}: {
  pending: PendingFileWriteConflict & { batch: { index: number; total: number } };
  onAnswer: (answer: FileBatchAnswer) => void;
}) {
  const [applyToRest, setApplyToRest] = useState(false);
  useEffect(() => setApplyToRest(false), [pending]);
  const { index, total } = pending.batch;
  const hasRest = index < total;
  const answer = (choice: FileBatchAnswer["choice"]) =>
    onAnswer({ choice, applyToRest: hasRest && applyToRest });
  const position = total > 1 ? `Conflict ${index} of ${total}. ` : "";
  return (
    <ConfirmDialog
      open
      title={writeTitle(pending)}
      variant="warn"
      message={wrapped(`${position}${writeMessage(pending)}`)}
      confirmLabel={writeConfirmLabel(pending)}
      confirmVariant={replaceVariant(writeReplaces(pending))}
      cancelLabel={`Cancel ${pending.verb.toLowerCase()}`}
      secondaryActions={[
        { label: "Skip", onClick: () => answer("skip"), testId: "file-move-conflict-skip" },
      ]}
      alternateAction={
        pending.keepBothName ? { label: "Keep both", onClick: () => answer("keepBoth") } : undefined
      }
      dontAskAgain={
        hasRest
          ? {
              checked: applyToRest,
              onChange: setApplyToRest,
              label: "Do the same for the rest",
              "data-testid": "file-move-conflict-apply-to-rest",
            }
          : undefined
      }
      testIdBase="file-move-conflict"
      data-testid="file-move-conflict-dialog"
      // Four actions (Cancel, Skip, Keep both, Replace) do not fit the default
      // width on one row; the wider dialog keeps the primary action beside its
      // alternatives instead of wrapping it onto a row of its own (#6547).
      size="lg"
      // With "the rest" ticked the confirm replaces every remaining file, so it
      // takes a deliberate activation of the button — never a stray Enter (#6542).
      confirmOnEnter={!(hasRest && applyToRest)}
      onConfirm={() => answer("replace")}
      onCancel={() => onAnswer({ choice: "cancel" })}
    >
      <ConflictPath destDir={pending.destDir} />
      <InPlaceWarning warning={inPlaceWarning(pending)} />
      <FileConflictDetails existing={pending.existing} incoming={pending.incoming} />
    </ConfirmDialog>
  );
}

/**
 * Confirms a request that would replace items already in the destination
 * folder — or that targets a folder that could not be listed to check: a
 * drag-to-move / Move to… / Paste, and a rename, upload or New File
 * (#5157). Nothing is overwritten without this confirmation. An upload or a
 * transfer-view copy (#8039) also offers "Keep both" (write under a free
 * name), and its cancel reads "Skip". It is the one place that asks a file
 * conflict question (guarded by fileConflictDialogGuard.test.ts).
 * A multi-file upload or drop asks one question for all its existing names,
 * then (on "Choose for each item") one per-file prompt each (#6521).
 * A folder copied onto a folder of the same name merges into it, so that
 * question says Merge rather than Replace (#9132), and says how many files
 * inside it replaces: with none it is a plain Merge, not a danger (#9154).
 * A move or rename onto an existing folder fails on every backend, so that
 * question says it cannot be done (#9154).
 */
export function FileMoveConflictDialog({
  pending,
  onConfirm,
  onKeepBoth,
  onCancel,
  onBatchAnswer,
}: FileMoveConflictDialogProps) {
  if (onBatchAnswer && isBatchConflict(pending)) {
    return <BatchConflictDialog pending={pending} onAnswer={onBatchAnswer} />;
  }
  if (onBatchAnswer && isWriteConflict(pending) && pending.batch) {
    return (
      <BatchItemConflictDialog
        pending={pending as PendingFileWriteConflict & { batch: { index: number; total: number } }}
        onAnswer={onBatchAnswer}
      />
    );
  }
  const verb = conflictVerb(pending);
  const write = isWriteConflict(pending) ? pending : null;
  const wording: Wording = !pending
    ? {
        title: `${verb} and replace?`,
        message: "",
        confirmLabel: `${verb} and replace`,
        replaces: true,
      }
    : write
      ? {
          title: writeTitle(write),
          message: writeMessage(write),
          confirmLabel: writeConfirmLabel(write),
          replaces: writeReplaces(write) && !isBlockedRename(write),
          ...(isBlockedRename(write) && { blockedReason: BLOCKED_REASON }),
        }
      : transferWording(pending as PendingFileMoveConflict, verb);
  const keepBoth =
    write?.keepBothName && onKeepBoth ? { label: "Keep both", onClick: onKeepBoth } : undefined;
  return (
    <ConfirmDialog
      open={pending !== null}
      title={wording.title}
      variant="warn"
      message={wrapped(wording.message)}
      confirmLabel={wording.confirmLabel}
      confirmVariant={replaceVariant(wording.replaces)}
      confirmDisabledReason={wording.blockedReason}
      cancelLabel={cancelSkips(write) ? "Skip" : "Cancel"}
      alternateAction={keepBoth}
      testIdBase="file-move-conflict"
      data-testid="file-move-conflict-dialog"
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <ConflictPath destDir={pending?.destDir} />
      <InPlaceWarning warning={inPlaceWarning(write)} />
      {write && <FileConflictDetails existing={write.existing} incoming={write.incoming} />}
    </ConfirmDialog>
  );
}
