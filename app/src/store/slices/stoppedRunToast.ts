/**
 * The one stopped-run toast (#9030). Every stop says it the same way, as every
 * failure does through `toastFailedRun` (#8583): a step-by-step run on one
 * terminal or many, and a typed-keys run on one or many. It draws the stop
 * square (`glyph: "stopped"`), the glyph the run's row, output panel and
 * History draw for Stopped; says where it stopped, what ran and whether keys
 * are left on the command line (#6926); and offers **Show <terminal>** (one
 * terminal that is still there) and the **History** link.
 */
import { toast, type ToastOptions } from "@/components/ui";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import { stepProgress, typedProgress } from "@/utils/runProgress";

import { automationHistoryLink } from "./automationRunActions";
import { ranBefore, stepWhat } from "./failedRunToast";
import {
  collapseWorkflowRunOutcome,
  keepWorkflowRunFailure,
  lineLeftNote,
} from "./workflowRunToasts";

/** How far a stopped run got on one terminal. */
export type StoppedProgress =
  /** A step-by-step run: the steps it completed, of `total`, and the step it was at. */
  | { kind: "steps"; completed: number; total: number; step?: AutomationStep }
  /** A typed-keys run: the parts it typed, of `total`. */
  | { kind: "typed"; typed: number; total: number };

/** One terminal a run was stopped in. */
export interface StoppedTarget {
  /** The terminal's title. */
  title: string;
  /** How far it got there; a run on several terminals says it in its summary. */
  progress?: StoppedProgress;
  /**
   * Keys it typed are left on the command line, with no Enter after them
   * (#6926): the 0-based step that typed them, or `true` when it types parts,
   * not steps.
   */
  lineLeft?: number | true;
  /** Brings the terminal to the front; absent when it is gone. */
  show?: () => void;
  /** Its record in the History, which the History link opens (#9162). */
  runId?: string;
}

/** A stopped run, for {@link toastStoppedRun}. */
export interface StoppedRunToast {
  /** The automation's name. */
  name: string;
  /** The toast to replace (the run's progress toast). */
  id: string;
  /** The automation, for **History**; none without it. */
  automationId?: string;
  /**
   * One terminal for a single run. A run on several terminals: the ones that
   * were stopped (only those with keys left are named).
   */
  stopped: readonly StoppedTarget[];
  /**
   * A run on several terminals: how they all ended ("1 of 2 completed, 1 not
   * finished").
   */
  summary?: string;
}

/** "at step 2 of 5 (Run command: make)" / "with 40 % typed": where it stopped. */
function stoppedAt(progress: StoppedProgress): string {
  if (progress.kind === "typed") return `with ${typedProgress(progress.typed, progress.total)}`;
  const at = stepProgress(progress.completed, progress.total).toLowerCase();
  return `at ${at}${progress.step ? stepWhat(progress.step) : ""}`;
}

/** "Step 1 was run.": what a step-by-step run did before its stop. */
function ranFirst(progress: StoppedProgress | undefined): string {
  if (progress?.kind !== "steps") return "";
  return ranBefore(progress.completed, { stepsCompleted: progress.completed });
}

/** The words and buttons of a stopped run's toast (#9030). A **pure** helper. */
export function stoppedRunToastSpec({
  name,
  automationId,
  stopped,
  summary,
}: Omit<StoppedRunToast, "id">): {
  title: string;
  options: Pick<ToastOptions, "description" | "action" | "link" | "glyph">;
  keep: boolean;
} {
  const fanout = summary !== undefined;
  const left = stopped.filter((s) => s.lineLeft !== undefined);
  const one = !fanout ? stopped[0] : undefined;
  const leftNote =
    left.length === 0
      ? ""
      : lineLeftNote(
          left.map((s) => s.title).join(", "),
          one && typeof one.lineLeft === "number" ? one.lineLeft : undefined
        );
  const description = [
    fanout
      ? `${summary}.`
      : one
        ? `Stopped in ${one.title}${one.progress ? ` ${stoppedAt(one.progress)}` : ""}.`
        : "",
    ranFirst(one?.progress),
    leftNote,
  ]
    .filter(Boolean)
    .join(" ");

  // Where to go, under the description as every run toast has it (#9123).
  // At its record: the first terminal it was stopped in (#9162).
  const runId = stopped.find((s) => s.runId)?.runId;
  const history = automationId ? automationHistoryLink(automationId, runId) : undefined;
  const show = one?.show
    ? { label: `Show ${one.title}`, testId: "automation-stopped-show", onClick: one.show }
    : undefined;
  return {
    title: `“${name}” stopped`,
    options: {
      description,
      glyph: "stopped",
      ...(show ? { action: show } : {}),
      ...(history ? { link: history } : {}),
    },
    keep: left.length > 0,
  };
}

/**
 * Show the toast of a stopped run (#9030): “Deploy” stopped, "Stopped in Bash 2
 * at step 2 of 5 (Run command: make). Step 1 was run.", with **Show Bash 2** and
 * the **History** link. A warning about keys left on the command line stays until
 * dismissed; otherwise it replaces the previous run's clean outcome (#5675).
 */
export function toastStoppedRun({ id, ...run }: StoppedRunToast): void {
  const { title, options, keep } = stoppedRunToastSpec(run);
  // toast-policy: explains-outcome — says where the run stopped and what it left
  toast.info(title, { id, ...options });
  if (keep) keepWorkflowRunFailure(id);
  else collapseWorkflowRunOutcome(id);
}
