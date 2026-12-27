import type { CSSProperties } from "react";

import { BreakableToken, TruncatedText } from "@/components/ui";
import { treeRowPaddingLeft } from "./TreeRow";

/** A next step a reason line offers. */
export interface RowReasonStep<Id extends string = string> {
  id: Id;
  label: string;
}

/** What a sidebar row says, under it, about why it failed or does not run. */
export interface RowReason<Id extends string = string> {
  /** One sentence, readable without hovering. */
  text: string;
  /**
   * The host as it appears in `text`, when the sentence names it: the line
   * keeps it on one line instead of breaking it at a hyphen (#6392).
   */
  host?: string;
  /** What helps, in the order shown. */
  steps: readonly RowReasonStep<Id>[];
  /**
   * `error`: shown red. `warning`: it runs but does not work (#9037), in the
   * warning text tone. `info`: a neutral next step (#6692).
   */
  tone: "error" | "warning" | "info";
}

/** Props for {@link RowReasonLine}. */
export interface RowReasonLineProps<Id extends string> {
  reason: RowReason<Id>;
  /** Take one of the reason's next steps. */
  onStep: (step: Id) => void;
  /** The line's test id. */
  testId: string;
  /** The steps' wrapper's test id. */
  stepsTestId: string;
  /** A step button's test id. */
  stepTestId: (step: Id) => string;
  /**
   * Whether Tab reaches the steps. In a roving tree they are reached from
   * their row only, while it is the tree's Tab stop (#8593). Default `true`.
   */
  tabbable?: boolean;
  /**
   * How deep its row stands: the `depth` its row's indent is placed with
   * ({@link treeRowPaddingLeft}). The line moves right by the same step per
   * level, so under a row in a folder, a chained hop or an offline agent it
   * keeps its place beside the row's icon (#9313). Default `0`.
   */
  depth?: number;
}

/**
 * The line's extra indent for a row at `depth` (#9313): what the row's own
 * indent gains over a top-level row's, set as `--row-reason-depth-indent`.
 * Nothing at the top level, so the line keeps its token indent there.
 */
export function rowReasonDepthStyle(depth: number): CSSProperties | undefined {
  if (depth <= 0) return undefined;
  const indent = treeRowPaddingLeft(depth) - treeRowPaddingLeft(0);
  return { "--row-reason-depth-indent": `${indent}px` } as CSSProperties;
}

/**
 * The reason's sentence. Its host stays on one line, cut with "…" and whole in
 * a tooltip when it is wider than the row; anything else (a raw error) wraps
 * only at the joints of its paths and hosts (#6392).
 */
function ReasonText({ reason }: { reason: RowReason }) {
  const at = reason.host ? reason.text.indexOf(reason.host) : -1;
  if (!reason.host || at < 0) return <BreakableToken text={reason.text} />;
  const after = reason.text.slice(at + reason.host.length);
  // The text right after the host up to the next space (a closing "." or ":")
  // shares the host's no-wrap run, so it never wraps onto a line alone (#9019).
  const glued = /^\S*/.exec(after)?.[0] ?? "";
  return (
    <>
      {reason.text.slice(0, at)}
      <span className="row-reason__host-run">
        <TruncatedText className="ui-token-host">{reason.host}</TruncatedText>
        {glued}
      </span>
      {after.slice(glued.length)}
    </>
  );
}

/** Props for {@link RowReasonSteps}. */
export interface RowReasonStepsProps<Id extends string> {
  steps: readonly RowReasonStep<Id>[];
  /** Take one of the steps. */
  onStep: (step: Id) => void;
  /** The steps' wrapper's test id. */
  testId?: string;
  /** A step button's test id. */
  stepTestId: (step: Id) => string;
  /** Whether Tab reaches the steps (#8593). Default `true`. */
  tabbable?: boolean;
}

/**
 * A sidebar line's next steps (#6526): padded buttons on their own line,
 * apart from each other with a "·", so two of them never read as one link.
 * Each step wraps whole, its "·" before it, so a line never ends in a "·"
 * (#9019). Each line's first "·" hangs left of the line's indent, where the
 * line cuts it off, so a wrapped line never starts with one either (#9167);
 * the first step holds an empty box of the "·"'s width in its place (CSS). One implementation for
 * every row that offers steps: agents, services, plugins and a stalled setup.
 */
export function RowReasonSteps<Id extends string>({
  steps,
  onStep,
  testId,
  stepTestId,
  tabbable = true,
}: RowReasonStepsProps<Id>) {
  return (
    <span className="agent-node__steps" data-testid={testId}>
      {steps.map((step, index) => (
        <span key={step.id} className="service-row__step">
          {index > 0 && (
            <span className="agent-node__step-sep" aria-hidden="true">
              ·
            </span>
          )}
          <button
            type="button"
            className="service-row__next"
            onClick={() => onStep(step.id)}
            tabIndex={tabbable ? undefined : -1}
            data-testid={stepTestId(step.id)}
          >
            {step.label}
          </button>
        </span>
      ))}
    </span>
  );
}

/**
 * The one failed-row line of the sidebar (#6160, #8333): why a row failed,
 * readable without hovering, under the row. A failed agent's connect and a
 * failed or stopped HTTP monitor say it the same way. Its next steps
 * ({@link RowReasonSteps}) sit on their own line under the sentence.
 */
export function RowReasonLine<Id extends string>({
  reason,
  onStep,
  testId,
  stepsTestId,
  stepTestId,
  tabbable = true,
  depth = 0,
}: RowReasonLineProps<Id>) {
  return (
    <p
      className="agent-node__hint agent-node__reason service-row__reason"
      style={rowReasonDepthStyle(depth)}
      data-state={reason.tone}
      data-testid={testId}
    >
      <ReasonText reason={reason} />
      {reason.steps.length > 0 && (
        <RowReasonSteps
          steps={reason.steps}
          onStep={onStep}
          testId={stepsTestId}
          stepTestId={stepTestId}
          tabbable={tabbable}
        />
      )}
    </p>
  );
}
