import type React from "react";
import { flushSync } from "react-dom";
import { useSortable } from "@dnd-kit/sortable";
import { sortableTransform } from "@/components/ui/sortableTransform";
import { pointerDragAttributes } from "@/components/ui/dragAttributes";
import { ChevronRight, GripVertical } from "lucide-react";
import { BLOCKED_GLYPH, BLOCKED_WORD } from "@/components/Sidebar/wordMark";
import { t } from "@/i18n/catalog";
import { Button } from "@/components/ui";
import { useLocalProcessSwitches } from "@/hooks/useExperimentalFeatures";
import { localProcessSwitchOff } from "@/utils/localProcessGate";
import { fromStepDraft, type StepDraft } from "./automationDraft";
import { FailureOptions } from "./FailureOptions";
import { KeyChips } from "./KeyChips";
import { useStepEditor } from "./stepEditorContext";
import { StepFields } from "./StepFields";
import {
  LOCAL_PROCESS_STEP_REASON,
  LOCAL_PROGRAMS_STEP_REASON,
  UNKNOWN_STEP_REASON,
  isKnownStepKind,
  stepKindIcon,
  stepKindLabel,
  stepNotes,
  stepSummary,
} from "./stepMeta";
import { StepRowMenu } from "./StepRowMenu";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Props of {@link StepRow}. */
export interface StepRowProps {
  draft: StepDraft;
  /** Path of the step (`0`, `2-then-1`), unique in the editor. */
  path: string;
  /** Position in its list, from 0. */
  index: number;
  total: number;
  onChange: (draft: StepDraft) => void;
  /** Move the step; `keepFocus` when its handle did it. */
  onMove: (direction: -1 | 1, keepFocus: boolean) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  /** Choose a step to add after this one (#8299). */
  onAddBelow: () => void;
}

/**
 * One step: a single line (handle, kind, what it does, notes, "…" menu) that
 * opens to the step's fields (#5637, #5818). Its failure options show once they
 * are set or asked for, so a plain step stays plain.
 */
export function StepRow({
  draft,
  path,
  index,
  total,
  onChange,
  onMove,
  onDuplicate,
  onDelete,
  onAddBelow,
}: StepRowProps) {
  const {
    automations,
    expanded,
    setExpanded,
    failureOpen,
    showFailure,
    errors,
    openSettings,
    stepNote,
    clearStepNote,
  } = useStepEditor();
  const localSwitchOff = localProcessSwitchOff(useLocalProcessSwitches());
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: draft.uid,
  });
  const style: React.CSSProperties = {
    transform: sortableTransform(transform),
    transition,
    opacity: isDragging ? 0.5 : undefined,
  };

  const step = fromStepDraft(draft);
  const open = expanded.has(draft.uid);
  const Icon = stepKindIcon(step.kind);
  const notes = stepNotes(step);
  const blocked = !isKnownStepKind(step.kind)
    ? UNKNOWN_STEP_REASON
    : step.kind === "run-local-process" && localSwitchOff !== null
      ? localSwitchOff === "experimental"
        ? LOCAL_PROCESS_STEP_REASON
        : LOCAL_PROGRAMS_STEP_REASON
      : null;
  // A wait for the user never goes on by itself, so nothing of it can fail softly.
  const hasFailure = step.kind !== "wait-for-user";
  const hasPolicy = hasFailure && (step.continueOnError === true || step.retry !== undefined);
  const bodyId = `automation-step-body-${path}`;
  // Why the last run failed here, until the step is edited (#8295).
  const failedNote = stepNote?.uid === draft.uid ? stepNote.text : null;
  const edit = (next: StepDraft) => {
    if (failedNote !== null) clearStepNote(draft.uid);
    onChange(next);
  };

  /** Open the row, then focus a field of it. */
  const openAndFocus = (selector: string) => {
    // Render the opened row first: the field is in it.
    flushSync(() => setExpanded(draft.uid, true));
    document.querySelector<HTMLElement>(selector)?.focus();
  };

  const handleGripKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    onMove(e.key === "ArrowUp" ? -1 : 1, true);
  };

  return (
    <li
      ref={setNodeRef}
      style={style}
      className="automation-step"
      data-step-uid={draft.uid}
      data-testid={`automation-editor-step-${path}`}
    >
      <div className="automation-step__header">
        <button
          type="button"
          className="automation-step__grip"
          data-testid={`automation-editor-step-grip-${path}`}
          {...pointerDragAttributes(attributes)}
          {...listeners}
          onKeyDown={handleGripKey}
          aria-label={`Reorder step ${index + 1}`}
        >
          <GripVertical size={ICON_SIZE.sm} />
        </button>
        <span className="automation-step__index">{index + 1}</span>
        <button
          type="button"
          className="automation-step__toggle"
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          onClick={() => setExpanded(draft.uid, !open)}
          data-testid={`automation-editor-step-toggle-${path}`}
        >
          <ChevronRight
            size={ICON_SIZE.sm}
            className={
              open
                ? "automation-step__chevron automation-step__chevron--open"
                : "automation-step__chevron"
            }
            aria-hidden="true"
          />
          <Icon size={ICON_SIZE.sm} />
          <span
            className="automation-step__kind"
            data-testid={`automation-editor-step-kind-${path}`}
            data-kind={step.kind}
          >
            {stepKindLabel(step.kind)}
          </span>
          <span
            className="automation-step__summary"
            data-testid={`automation-editor-step-summary-${path}`}
          >
            {!open && (
              <span className="automation-step__summary-value">
                {/* Keys as named chips, as the rows show them (#6212). */}
                {step.kind === "type-keys" && step.chunks.some((c) => c.data !== "") ? (
                  <KeyChips data={step.chunks.map((c) => c.data).join("")} />
                ) : (
                  stepSummary(step, automations)
                )}
              </span>
            )}
            {!open && notes.length > 0 && (
              <span className="automation-step__notes">{notes.join(" · ")}</span>
            )}
            {blocked !== null && (
              <span className="automation-step__blocked">
                <BLOCKED_GLYPH size={ICON_SIZE.xs} aria-hidden="true" /> {t(BLOCKED_WORD)}
              </span>
            )}
          </span>
        </button>
        <StepRowMenu
          path={path}
          index={index}
          total={total}
          onAddBelow={onAddBelow}
          onFailure={
            hasFailure
              ? () => {
                  flushSync(() => showFailure(draft.uid));
                  openAndFocus(`#automation-step-on-failure-${path}`);
                }
              : undefined
          }
          onSpeed={
            step.kind === "type-keys" &&
            ((draft.keys?.length ?? 0) > 1 || (step.timing ?? "recorded") !== "recorded")
              ? () => openAndFocus(`#automation-step-speed-${path}`)
              : undefined
          }
          onMove={(direction) => onMove(direction, false)}
          onDuplicate={onDuplicate}
          onDelete={onDelete}
        />
      </div>
      {open && (
        <div
          id={bodyId}
          className="automation-step__body"
          data-testid={`automation-editor-step-body-${path}`}
        >
          {failedNote !== null && (
            <div
              className="automation-step__note automation-step__note--warning"
              data-testid={`automation-editor-step-failed-${path}`}
            >
              Failed in the last run: {failedNote}
            </div>
          )}
          {blocked !== null && (
            <div
              className="automation-step__note automation-step__note--warning"
              data-testid={`automation-editor-step-blocked-${path}`}
            >
              {blocked}{" "}
              {(blocked === LOCAL_PROCESS_STEP_REASON ||
                blocked === LOCAL_PROGRAMS_STEP_REASON) && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    openSettings(
                      blocked === LOCAL_PROCESS_STEP_REASON ? "general" : "local-programs"
                    )
                  }
                  data-testid={`automation-editor-step-open-settings-${path}`}
                >
                  Open settings
                </Button>
              )}
            </div>
          )}
          <StepFields draft={draft} path={path} stepNumber={index + 1} onChange={edit} />
          {(hasPolicy || (hasFailure && failureOpen.has(draft.uid))) && (
            <FailureOptions
              path={path}
              step={draft.step}
              errors={{
                count: errors[`steps.${draft.uid}.retry.count`],
                delayMs: errors[`steps.${draft.uid}.retry.delayMs`],
              }}
              onChange={(next) => edit({ ...draft, step: next })}
            />
          )}
        </div>
      )}
    </li>
  );
}
