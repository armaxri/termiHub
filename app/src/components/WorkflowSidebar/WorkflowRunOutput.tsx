import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useAppStore } from "@/store/appStore";
import { useProjectedWorkflowRun } from "@/store/useProjectedWorkflowRun";
import { Button, Tooltip, EmptyState, StopIcon } from "@/components/ui";
import type { WorkflowRunOutputState } from "@/store/appStore";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { runStateGlyph } from "@/components/AutomationSidebar/runStateGlyph";
import { useAutomationSections } from "@/components/AutomationSidebar/automationSections";
import { stopRunningAutomation } from "@/utils/automationTabBadge";
import "./WorkflowRunOutput.css";

/** Human-readable label for each run-output status. */
const STATUS_LABEL: Record<WorkflowRunOutputState["status"], string> = {
  running: "Running",
  completed: "Completed",
  cancelled: "Stopped",
  failed: "Failed",
};

/** Whose output it is (#8584): "Build the release · step 1". */
export function runOutputTitle(run: Pick<WorkflowRunOutputState, "workflowName" | "step">): string {
  return run.step === undefined ? run.workflowName : `${run.workflowName} · step ${run.step}`;
}

/** One printed line, as {@link RunOutputLines} draws it. */
export interface RunOutputLine {
  stream: "stdout" | "stderr";
  text: string;
}

/**
 * A program's printed lines, stderr in the error colour: the one look of
 * program output, in the panel and in a run's History entry (#8584).
 */
export function RunOutputLines({ lines }: { lines: readonly RunOutputLine[] }) {
  return (
    <>
      {lines.map((line, index) => (
        <div
          key={"id" in line ? String(line.id) : index}
          className={`workflow-run-output__line workflow-run-output__line--${line.stream}`}
          data-stream={line.stream}
        >
          {line.text}
        </div>
      ))}
    </>
  );
}

/**
 * Describe the process's exit outcome for the surface footer: a timeout, a
 * cancellation, or a concrete exit code. Returns `null` while the process is
 * still running and has not reported anything terminal yet.
 */
function describeOutcome(run: WorkflowRunOutputState): string | null {
  if (run.timedOut) return "Timed out";
  if (run.status === "cancelled") return "Cancelled";
  if (run.exitCode !== null) return `Exit code ${run.exitCode}`;
  if (run.status === "failed") return run.error ?? "Failed";
  return null;
}

/**
 * Inline run-output panel for a `run-local-process` workflow step (#1865).
 *
 * Renders at the foot of the Workflow Manager whenever a run has spawned (or
 * recently spawned) a local process, showing its streamed stdout/stderr as it
 * arrives, a live status indicator, and the final exit outcome — so the user
 * sees a local-process step's output inline in the workflow UI rather than
 * having to open the LogViewer. It consumes the streamed output the store
 * accumulates from #1857's `subscribeLocalProcessOutput` events; it adds no new
 * backend channel. Nothing renders when there is no run output to show.
 */
export function WorkflowRunOutput() {
  // The panel's identity + status are sourced from the authoritative projected
  // `workflow-run` region (#2206 reducer-removal); the streamed lines/exitCode/
  // timedOut are merged in from the bridge's frontend-owned content store.
  const { workflowRunOutput: run } = useProjectedWorkflowRun();
  const dismiss = useAppStore((s) => s.dismissWorkflowRunOutput);
  const cancelWorkflowRun = useAppStore((s) => s.cancelWorkflowRun);
  const cancelMacroPlayback = useAppStore((s) => s.cancelMacroPlayback);
  const cancelMacroPlaybackOnTab = useAppStore((s) => s.cancelMacroPlaybackOnTab);

  const scrollRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const lineCount = run?.lines.length ?? 0;
  // "Show output" of a run's toast or History entry asks for the panel (#8584).
  const revealed = useAutomationSections((s) => s.outputRevealed);

  // Keep the newest output in view as lines stream in.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lineCount]);

  useEffect(() => {
    if (revealed === 0) return;
    const el = panelRef.current;
    el?.scrollIntoView?.({ block: "nearest" });
    el?.focus({ preventScroll: true });
  }, [revealed]);

  if (!run) return null;

  const outcome = describeOutcome(run);
  const isRunning = run.status === "running";
  const commandLine = [run.program, ...run.args].join(" ");
  const title = runOutputTitle(run);
  // Stop only this panel's run, the way every other Stop does (#8581, #8617).
  // A panel that does not know its run (a legacy open) offers no Stop: it
  // must never stop every run.
  const runId = run.runId;
  const stop =
    runId === undefined
      ? null
      : () =>
          stopRunningAutomation(
            { cancelWorkflowRun, cancelMacroPlayback, cancelMacroPlaybackOnTab },
            { kind: "workflow", runId }
          );

  return (
    <section
      ref={panelRef}
      className={`workflow-run-output workflow-run-output--${run.status}`}
      data-testid="workflow-run-output"
      aria-label={`Output of ${title}`}
      tabIndex={-1}
    >
      {/* Groups the title and its tools, no landmark (#8594). */}
      <header role="none" className="workflow-run-output__header">
        <span
          className="workflow-run-output__status"
          data-testid="workflow-run-output-status"
          data-status={run.status}
        >
          {runStateGlyph(run.status)}
          {STATUS_LABEL[run.status]}
        </span>
        <span
          className="workflow-run-output__title"
          data-testid="workflow-run-output-title"
          title={title}
        >
          {title}
        </span>
        {isRunning ? (
          stop && (
            <Tooltip content="Stop" side="top">
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                aria-label="Stop the automation"
                data-testid="workflow-run-output-stop"
                icon={<StopIcon size={ICON_SIZE.xs} />}
                onClick={stop}
              />
            </Tooltip>
          )
        ) : (
          <Tooltip content="Dismiss" side="top">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              aria-label="Dismiss run output"
              data-testid="workflow-run-output-dismiss"
              icon={<X size={ICON_SIZE.xs} />}
              onClick={dismiss}
            />
          </Tooltip>
        )}
      </header>

      <div className="workflow-run-output__command" data-testid="workflow-run-output-command">
        <MEANING_ICONS.commandLine size={ICON_SIZE.xs} aria-hidden="true" />
        <code title={commandLine}>{commandLine}</code>
      </div>

      <div
        className="workflow-run-output__stream"
        data-testid="workflow-run-output-stream"
        ref={scrollRef}
        role="log"
        aria-live="polite"
      >
        {lineCount === 0 ? (
          <EmptyState
            title={isRunning ? "Waiting for output…" : "No output"}
            role={null}
            data-testid="workflow-run-output-empty"
          />
        ) : (
          <RunOutputLines lines={run.lines} />
        )}
      </div>

      {outcome ? (
        <footer className="workflow-run-output__footer" data-testid="workflow-run-output-outcome">
          {outcome}
        </footer>
      ) : null}
    </section>
  );
}
