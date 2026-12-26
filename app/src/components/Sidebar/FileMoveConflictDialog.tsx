import { useEffect, useState } from "react";
import { BreakableToken, ConfirmDialog, RadioGroup } from "@/components/ui";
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
import "./FileMoveConflictDialog.css";
import { quoteName } from "@/utils/joinWords";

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

/** The dialog's verb ("Move", "Paste", "Rename", "Upload", "Download", "Create"). */
function conflictVerb(pending: PendingFileConflict | null): string {
  if (isWriteConflict(pending) || isBatchConflict(pending)) return pending.verb;
  return pending?.fromClipboard ? "Paste" : pending?.operation === "copy" ? "Copy" : "Move";
}

/**
 * What a folder copied onto a folder of the same name does (#9132): it merges,
 * so only the files inside with the same name are replaced.
 */
function mergeNote(count: number): string {
  return `Files with the same name inside ${count === 1 ? "it" : "them"} will be replaced; other files there stay.`;
}

/** Whether a single-entry prompt is a folder merge (#9132) rather than a replace. */
function isMerge(pending: PendingFileWriteConflict): boolean {
  return !!pending.mergesFolder && pending.conflicts !== null;
}

/** The title of a rename / upload / New File prompt. */
function writeTitle(pending: PendingFileWriteConflict): string {
  return isMerge(pending)
    ? `Merge into ${quoteName(pending.name)}?`
    : `${pending.verb} and replace?`;
}

/** The confirm label of a rename / upload / New File prompt. */
function writeConfirmLabel(pending: PendingFileWriteConflict): string {
  return isMerge(pending) ? "Merge" : `${pending.verb} and replace`;
}

/** The body of a rename / upload / New File prompt (#5157). */
function writeMessage(pending: PendingFileWriteConflict): string {
  if (pending.conflicts === null) {
    return `Could not check ${pending.destDir} for existing items. ${pending.verb} ${quoteName(pending.name)} anyway? An item with the same name will be replaced.`;
  }
  const keepBoth = pending.keepBothName
    ? ` or keep both as ${quoteName(pending.keepBothName)}`
    : "";
  if (isMerge(pending)) {
    return `${quoteName(pending.name)} already exists in ${pending.destDir}. Merge into it${keepBoth}? ${mergeNote(1)}`;
  }
  return `${quoteName(pending.name)} already exists in ${pending.destDir}. Replace it${keepBoth}?`;
}

/**
 * The title, body and confirm label of a move / copy / paste prompt. A copy
 * whose conflicts include folders says those merge (#9132).
 */
function transferWording(
  pending: PendingFileMoveConflict,
  verb: string
): { title: string; message: string; confirmLabel: string } {
  const replace = { title: `${verb} and replace?`, confirmLabel: `${verb} and replace` };
  const { conflicts, destDir } = pending;
  if (conflicts === null) {
    return {
      ...replace,
      message: `Could not check ${destDir} for existing items. ${verb} anyway? Items with the same name will be replaced.`,
    };
  }
  const exist = `${conflictSummary(conflicts)} already ${
    conflicts.length === 1 ? "exists" : "exist"
  } in ${destDir}.`;
  const folders = pending.folders ?? [];
  if (folders.length === 0) {
    return { ...replace, message: `${exist} Replace ${conflicts.length === 1 ? "it" : "them"}?` };
  }
  if (folders.length >= conflicts.length) {
    return {
      title:
        conflicts.length === 1 ? `Merge into ${quoteName(conflicts[0])}?` : "Merge into folders?",
      message: `${exist} Merge into ${conflicts.length === 1 ? "it" : "them"}? ${mergeNote(conflicts.length)}`,
      confirmLabel: "Merge",
    };
  }
  return {
    title: "Replace files and merge folders?",
    message: `${exist} Replace the files and merge into the folders (${conflictSummary(folders)})? Files with the same name inside those folders will be replaced; other files there stay.`,
    confirmLabel: "Replace and merge",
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
          `Could not check ${pending.destDir} for existing items. ${verb} all ${pending.total} items anyway? Items with the same name will be replaced.`
        )}
        confirmLabel={`${verb} and replace`}
        confirmVariant="danger"
        cancelLabel={`Cancel ${verb.toLowerCase()}`}
        testIdBase="file-move-conflict"
        data-testid="file-move-conflict-dialog"
        onConfirm={() => onAnswer({ choice: "replace" })}
        onCancel={cancel}
      />
    );
  }
  const conflicts = pending?.conflicts ?? [];
  const allConflict = pending !== null && conflicts.length >= pending.total;
  const merge = batchMerge(pending);
  const mergeSentence =
    merge === "none"
      ? ""
      : ` Folders are merged: files with the same name inside them are replaced; other files there stay.`;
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
          ? `${conflicts.length} of ${pending.total} items already exist in ${pending.destDir}: ${conflictSummary(conflicts)}.${mergeSentence}`
          : ""
      )}
      confirmLabel={batchConfirmLabel(choice, verb, allConflict, merge)}
      confirmVariant={choice === "replace" ? "danger" : "primary"}
      cancelLabel={`Cancel ${verb.toLowerCase()}`}
      testIdBase="file-move-conflict"
      data-testid="file-move-conflict-dialog"
      onConfirm={() => onAnswer({ choice })}
      onCancel={cancel}
    >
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
      confirmVariant="danger"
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
 * question says Merge rather than Replace (#9132).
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
  const wording = !pending
    ? { title: `${verb} and replace?`, message: "", confirmLabel: `${verb} and replace` }
    : write
      ? {
          title: writeTitle(write),
          message: writeMessage(write),
          confirmLabel: writeConfirmLabel(write),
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
      confirmVariant="danger"
      cancelLabel={cancelSkips(write) ? "Skip" : "Cancel"}
      alternateAction={keepBoth}
      testIdBase="file-move-conflict"
      data-testid="file-move-conflict-dialog"
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      {write && <FileConflictDetails existing={write.existing} incoming={write.incoming} />}
    </ConfirmDialog>
  );
}
