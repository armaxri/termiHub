import { toast, type ToastOptions } from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";
import { countOf, joinWordsCapped, LISTED_WORDS, quoteName } from "@/utils/joinWords";
import {
  failedAction,
  restWillFailToo,
  runMaybeTrackedTransfer,
  settleMaybeTracked,
  transferErrorMessage,
  transferProgress,
} from "./transferFeedback";

/**
 * The interruption handling every copy of several items shares (#9134).
 *
 * Each item runs with the feedback of `runMaybeTrackedTransfer`. Once one
 * fails, the batch stops: the items after it are not tried. When the run
 * ends ({@link TransferBatch.finish}), its toast says what failed, why, and
 * what was not tried, with two buttons:
 *
 * - **Continue** skips the failed item and runs the rest in the same batch;
 * - **Stop** leaves the rest untouched and says so in the summary.
 *
 * Continue leads, unless the cause will fail the rest too (#10182): a cause
 * Retry won't fix that concerns the destination (a read-only folder, a full
 * disk, a missing folder; {@link restWillFailToo}). Stop leads then, and the
 * toast says the rest will likely fail for the same reason.
 *
 * A batch that did not copy every item ends with one summary counting what
 * was copied, what failed and what was not tried. With a way to run them
 * again (the constructor's `onTryAgain`), it offers **Try again**, which
 * copies exactly the failed and untried items in a new batch. A batch of one
 * item fails as `runMaybeTrackedTransfer` does.
 *
 * A user's Cancel is no failure (#9402): the batch ends there quietly, with
 * no interruption toast and no Continue; the items after it are not tried.
 *
 * The batch is an object rather than a loop so that a caller which runs its
 * items through another engine (the transfer view's conflict questions,
 * #8039) can still hand each item to it, then finish it once that engine is
 * done.
 */

/** A toast button. */
type ToastAction = NonNullable<ToastOptions["action"]>;

/** The words a {@link TransferBatch} speaks in. */
export interface TransferBatchWords {
  /** The verb as a label starts with it: `Copy`. */
  verb: string;
  /** While an item runs: `Copying`. */
  pending: string;
  /** Once it landed: `Copied`. */
  done: string;
  /** Where the items go, as the summary names it. */
  destination: string;
}

/** The words of a copy into `destination`, as the summary names it. */
export function copyBatchWords(destination: string): TransferBatchWords {
  return { verb: "Copy", pending: "Copying", done: "Copied", destination };
}

/** What a batch did so far, by item name. */
export interface TransferBatchTally {
  done: string[];
  failed: string[];
  notTried: string[];
}

/** How one item of a batch ended. */
export type TransferBatchOutcome = "done" | "failed" | "cancelled" | "notTried";

/**
 * The summary of a batch that did not copy every item:
 * `Copied 1 of 5 items to /srv` and `1 failed: “b”. 3 not tried: “c”, “d” and “e”.`
 */
export function transferBatchSummary(
  tally: TransferBatchTally,
  words: TransferBatchWords
): { title: string; description: string } {
  const total = tally.done.length + tally.failed.length + tally.notTried.length;
  const parts: string[] = [];
  if (tally.failed.length > 0) {
    parts.push(`${tally.failed.length} failed: ${joinWordsCapped(tally.failed.map(quoteName))}.`);
  }
  if (tally.notTried.length > 0) {
    parts.push(
      `${tally.notTried.length} not tried: ${joinWordsCapped(tally.notTried.map(quoteName))}.`
    );
  }
  return {
    title: `${words.done} ${tally.done.length} of ${countOf(total, "item")} to ${words.destination}`,
    description: parts.join(" "),
  };
}

/** The failure a batch stopped at. */
interface StopPoint {
  name: string;
  error: unknown;
  /** The event path already reported it (or is quiet on cancel). */
  surfaced: boolean;
  toastId: string | number;
}

/** A copy of several items with the shared interruption handling (#9134). */
export class TransferBatch {
  /** What the batch did so far. */
  readonly tally: TransferBatchTally = { done: [], failed: [], notTried: [] };
  private stop: StopPoint | null = null;
  /** The user cancelled an item (#9402): the batch ends without trying the rest. */
  private cancelled = false;

  /**
   * `onTryAgain` runs the named items again, in a new batch, for the
   * summary's Try again (#10182); without it the summary offers none.
   */
  constructor(
    private readonly words: TransferBatchWords,
    private readonly onTryAgain?: (names: string[]) => void
  ) {}

  /**
   * Run one item, unless the batch has stopped at a failure: the item is
   * then not tried. Never rejects.
   */
  async run(name: string, leg: () => Promise<boolean>): Promise<TransferBatchOutcome> {
    if (this.stop || this.cancelled) {
      this.tally.notTried.push(name);
      return "notTried";
    }
    const toastId = transferProgress(`${this.words.pending} ${name}…`);
    const outcome = await settleMaybeTracked(leg, toastId, `${this.words.done} ${name}`);
    if (outcome.ok) {
      this.tally.done.push(name);
      return "done";
    }
    if (outcome.cancelled) {
      // The panel already shows the cancelled row; nothing went wrong.
      toast.dismiss(toastId);
      frontendLog("file_transfer", `${this.label(name)} cancelled; the batch ends here`);
      this.cancelled = true;
      return "cancelled";
    }
    this.tally.failed.push(name);
    frontendLog(
      "file_transfer",
      `${this.label(name)} failed: ${transferErrorMessage(outcome.error)}`
    );
    this.stop = { name, error: outcome.error, surfaced: outcome.surfaced, toastId };
    return "failed";
  }

  /**
   * End this run of the batch. A failure with items left after it shows the
   * interruption; Continue hands `onContinue` the names not tried, for the
   * caller to run them in this batch and finish it again.
   */
  finish(onContinue: (notTried: string[]) => void): void {
    if (this.cancelled) {
      // Ended by the user's Cancel: quiet, and nothing left to continue.
      this.cancelled = false;
      this.stop = null;
      this.tally.notTried.splice(0);
      return;
    }
    const stop = this.stop;
    this.stop = null;
    if (!stop) {
      // Continued past a failure: say once what did not land.
      if (this.tally.failed.length > 0) this.warnSummary();
      return;
    }
    const rest = this.tally.notTried.splice(0);
    if (rest.length > 0) {
      this.interrupt(stop, rest, onContinue);
      return;
    }
    const total = this.tally.done.length + this.tally.failed.length;
    if (total === 1 && stop.surfaced) {
      toast.dismiss(stop.toastId);
      return;
    }
    toast.failure({
      title: `Couldn't ${failedAction(this.label(stop.name))}`,
      reason: stop.error,
      // The last item: its failure carries the summary, and its Try again.
      ...(total > 1 && { next: this.summaryLine(), action: this.tryAgainAction() }),
      id: stop.toastId,
    });
  }

  /** The label of an item, as a failure title reads it: `Copy “b”`. */
  private label(name: string): string {
    return `${this.words.verb} ${quoteName(name)}`;
  }

  private summaryLine(): string {
    const summary = transferBatchSummary(this.tally, this.words);
    return `${summary.title}. ${summary.description}`;
  }

  private warnSummary(): void {
    const summary = transferBatchSummary(this.tally, this.words);
    toast.warning(summary.title, {
      description: summary.description,
      action: this.tryAgainAction(),
    });
  }

  /**
   * Try again (#10182): the failed and untried items, as the summary counts
   * them now, in a new batch; `undefined` without an `onTryAgain`.
   */
  private tryAgainAction(): ToastAction | undefined {
    const onTryAgain = this.onTryAgain;
    if (!onTryAgain) return undefined;
    const names = [...this.tally.failed, ...this.tally.notTried];
    if (names.length === 0) return undefined;
    return {
      label: "Try again",
      testId: "transfer-batch-try-again",
      onClick: () => onTryAgain(names),
    };
  }

  /** The interruption: `stop` failed and `rest` was not tried. */
  private interrupt(stop: StopPoint, rest: string[], onContinue: (rest: string[]) => void): void {
    const verb = this.words.verb.toLowerCase();
    // A cause that fails the destination fails the rest too: Stop leads (#10182).
    const stopLeads = restWillFailToo(stop.error, this.words.destination);
    const continueButton: ToastAction = {
      label: "Continue",
      testId: "transfer-batch-continue",
      onClick: () => onContinue(rest),
    };
    const stopButton: ToastAction = {
      label: "Stop",
      testId: "transfer-batch-stop",
      onClick: () => {
        this.tally.notTried.push(...rest);
        this.warnSummary();
      },
    };
    toast.failure({
      title: `Couldn't ${failedAction(this.label(stop.name))}`,
      reason: stop.error,
      next:
        `Not tried yet: ${joinWordsCapped(rest.map(quoteName))}. ` +
        (stopLeads ? "The rest will likely fail for the same reason. " : "") +
        `Continue skips ${quoteName(stop.name)} and tries to ${verb} the rest.`,
      details: rest.length > LISTED_WORDS ? rest : undefined,
      id: stop.toastId,
      testId: "transfer-batch-interrupted",
      ...(stopLeads
        ? {
            action: stopButton,
            // toast-decline: continue — goes on against the advice to stop
            cancel: continueButton,
          }
        : {
            action: continueButton,
            // toast-decline: stop — ends the batch here; what was not tried stays untried
            cancel: stopButton,
          }),
    });
  }
}

/** One item of a {@link runTransferBatch}. */
export interface TransferBatchItem {
  /** The item's name as the toasts show it. */
  name: string;
  /** Copy it; resolves to whether the leg is tracked by the transfer queue. */
  run: () => Promise<boolean>;
}

/**
 * Run `items` in turn as one {@link TransferBatch}: a Continue runs the rest
 * in it. A single item fails exactly as {@link runMaybeTrackedTransfer} does.
 * Resolves, once this run ends (an interruption ends it), to whether every
 * item landed.
 */
export async function runTransferBatch(
  items: readonly TransferBatchItem[],
  words: TransferBatchWords
): Promise<boolean> {
  if (items.length === 1) {
    const [item] = items;
    return runMaybeTrackedTransfer(`${words.verb} ${quoteName(item.name)}`, item.run, {
      loading: `${words.pending} ${item.name}…`,
      success: `${words.done} ${item.name}`,
    });
  }
  const batch = new TransferBatch(words, (names) => {
    void runTransferBatch(
      items.filter((item) => names.includes(item.name)),
      words
    );
  });
  const runAll = async (list: readonly TransferBatchItem[]): Promise<boolean> => {
    let all = true;
    for (const item of list) all = (await batch.run(item.name, item.run)) === "done" && all;
    batch.finish((rest) => void runAll(list.filter((item) => rest.includes(item.name))));
    return all;
  };
  return runAll(items);
}
