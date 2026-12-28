import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { describeLeftOut } from "@/services/automationFileIo";
import { flushSync } from "react-dom";
import {
  Button,
  Callout,
  CutName,
  Field,
  InlineStatus,
  Input,
  LiveRegion,
  Modal,
  ModalClose,
  ModalFootStatus,
} from "@/components/ui";
import { stillNeededLine } from "@/components/ui/stillNeeded";
import { StillNeededMessage } from "@/components/ui/StillNeededMessage";
import { useRefusedSave } from "@/components/ui/useRefusedSave";
import { useEditorKeyboard } from "@/hooks/useEditorKeyboard";
import { useConnectionIdChanges } from "@/hooks/useFollowConnectionIdChanges";
import { useRevealOnSave } from "@/hooks/useRevealedErrors";
import { useLocalProcessSwitches } from "@/hooks/useExperimentalFeatures";
import { getActiveTab, useAppStore } from "@/store/appStore";
import { activeTreeTabs } from "@/store/layoutSelectors";
import { saveRunTarget } from "./saveRunTarget";
import type { RecordedTake } from "@/store/slices/recordingSlice";
import { showTerminal } from "@/utils/showTerminal";
import type { Automation } from "@/types/generated/Automation";
import { remapTriggerConnections } from "@/utils/connectionIdChanges";
import { ITEM_DESCRIPTION_MAX_LENGTH } from "@/utils/itemDescription";
import {
  draftContentKey,
  fromDraft,
  onlyTypesKeys,
  remapDraftTriggers,
  toDraft,
  stepAtPath,
  visitStepDrafts,
  type AutomationDraft,
  type StepDraft,
} from "./automationDraft";
import { useAutomationEditor, type EditorStepTarget } from "./automationEditorStore";
import { blockedSummary } from "./blockedSteps";
import {
  draftErrors,
  draftValues,
  firstStepProblem,
  MISSING_KEY,
  missingFields,
  unsavedNote,
  stepsWithErrors,
  STEP_LIST_ERROR,
} from "./draftValidation";
import { EditorSection } from "./EditorSection";
import { ParametersEditor } from "./ParametersEditor";
import { insertRecording, recordedNote, withRecordedSecrets } from "./recordedSteps";
import { RecordStepsButton } from "./RecordStepsButton";
import { StepEditorProvider, type StepEditorContextValue } from "./stepEditorContext";
import { StepList } from "./StepList";
import { StepTree } from "./StepTree";
import { hotkeyConflict } from "./HotkeyField";
import { tf } from "@/i18n/catalog";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { triggerKindLabel } from "./stepMeta";
import type { AutomationTrigger } from "@/types/generated/AutomationTrigger";
import { triggerBlocked, unattendedStartBlocked } from "@/utils/triggerBlocked";
import { waitingStep } from "@/utils/unattended";
import { WhenItRuns, whenItRunsSummary } from "./WhenItRuns";
import "./AutomationEditor.css";

/** What the user asked for when saving. */
export interface AutomationSaveRequest {
  /** The automation to store; `null` when an existing one was not changed. */
  automation: Automation | null;
  /** Run it right after saving. */
  run: boolean;
  /**
   * The terminal the footer named to run in (#6700); `null` without one, and
   * the run picker asks where.
   */
  runTabId?: string | null;
  /** Open the schedule editor for it right after saving. */
  schedule: boolean;
}

/** Props of {@link AutomationEditorDialog}. */
export interface AutomationEditorDialogProps {
  /** The automation to edit, as it was when the editor opened. */
  automation: Automation;
  /** Not stored yet. */
  isNew: boolean;
  /**
   * Open on this step (#8295): it and the steps it sits in open, scrolled into
   * view, its first field focused, with the note at its top until it is edited.
   */
  step?: EditorStepTarget;
  /** Open on its triggers, its first hotkey focused (#9776): "Change" in the shortcut list. */
  atTriggers?: boolean;
  /** Dismissed without saving. */
  onClose: () => void;
  /**
   * Store the result. The dialog stays open, with its edits, while this is
   * pending and when it rejects; the caller closes it by unmounting it.
   */
  onSave: (request: AutomationSaveRequest) => Promise<void>;
}

/** A set with `value` added or removed. */
function toggled(set: ReadonlySet<string>, value: string, on: boolean): ReadonlySet<string> {
  const next = new Set(set);
  if (on) next.add(value);
  else next.delete(value);
  return next;
}

/** The uid of the automation's own step `el` sits in, if any. */
function outermostStep(el: Element): string | null {
  let step = el.closest<HTMLElement>("[data-step-uid]");
  for (let outer = step; outer; ) {
    step = outer;
    outer = outer.parentElement?.closest<HTMLElement>("[data-step-uid]") ?? null;
  }
  return step?.dataset.stepUid ?? null;
}

/** The first field of a step's own body, else its toggle (#8295). */
const STEP_FIELD =
  ":scope > .automation-step__body :is(input, textarea, select, button):not(.type-keys__more)";

/** The first hotkey field, where "Change" in the shortcut list lands (#9776). */
const HOTKEY_FIELD = 'input[id^="automation-trigger-binding-"]';

/** Every step uid of a list, nested ones included. */
function allUids(steps: readonly StepDraft[]): string[] {
  const uids: string[] = [];
  visitStepDrafts(steps, (step) => uids.push(step.uid));
  return uids;
}

/**
 * The one automation editor (#5818, slice 7), with progressive disclosure: name,
 * description and steps first. Triggers, the values to ask for and tags are
 * sections that open on demand, and an automation that only types keystrokes
 * never shows the values to ask for (its keys are typed exactly, so nothing
 * could use them). Edits are held here and stored only on Save, so closing the
 * dialog discards them after asking.
 *
 * Mount it with a fresh `key` per opening.
 */
export function AutomationEditorDialog({
  automation,
  isNew,
  step: openOn,
  atTriggers = false,
  onClose,
  onSave,
}: AutomationEditorDialogProps) {
  // `base` is what is stored, `initial` its draft: both follow a connection
  // rename, so that alone does not count as an edit (#3603).
  const [base, setBase] = useState(automation);
  const [initial, setInitial] = useState<AutomationDraft>(() => toDraft(automation));
  const [draft, setDraft] = useState<AutomationDraft>(initial);
  const [scheduleAfterSave, setScheduleAfterSave] = useState(false);
  // A new automation's steps are there to be filled in; stored ones read as one
  // line each until asked for (#5637).
  // A failed run opens it on the step that failed, and the steps around it (#8295).
  const [landOn] = useState(() => {
    const found = openOn ? stepAtPath(initial.steps, openOn.path) : null;
    return found ? { uid: found.step.uid, open: [...found.ancestors, found.step] } : null;
  });
  const [expanded, setExpandedSet] = useState<ReadonlySet<string>>(
    () => new Set(isNew ? allUids(initial.steps) : (landOn?.open.map((s) => s.uid) ?? []))
  );
  // Why the run failed there, until the step is edited.
  const [stepNote, setStepNote] = useState(() =>
    landOn && openOn?.note ? { uid: landOn.uid, text: openOn.note } : null
  );
  // Read when the Modal's focus scope mounts: the row is rendered by then. Only
  // the first opening lands there; a return from the settings starts as usual.
  const landed = useRef(false);
  const landRef = useMemo<RefObject<HTMLElement | null>>(
    () => ({
      get current() {
        if (landed.current) return null;
        if (!landOn) {
          if (!atTriggers) return null;
          landed.current = true;
          return document.querySelector<HTMLElement>(HOTKEY_FIELD);
        }
        landed.current = true;
        const row = document.querySelector<HTMLElement>(`[data-step-uid="${landOn.uid}"]`);
        row?.scrollIntoView?.({ block: "center" });
        return (
          row?.querySelector<HTMLElement>(STEP_FIELD) ??
          row?.querySelector<HTMLElement>(".automation-step__toggle") ??
          null
        );
      },
    }),
    [landOn, atTriggers]
  );
  const [failureOpen, setFailureOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [announcement, setAnnouncement] = useState("");

  const automations = useAppStore((s) => s.automations);
  const schedules = useAppStore((s) => s.schedules);
  const linked = schedules.filter((x) => x.action.automationId === automation.id);
  const { connections } = useProjectedConnections();
  const [whenOpen, setWhenOpen] = useState(atTriggers);
  const [valuesOpen, setValuesOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const primaryRef = useRef<HTMLButtonElement>(null);

  // "Record steps" (slice 8): the editor hides while the user types in a
  // terminal, keeps its draft, and comes back with the recording as a step.
  const recordingHere = useAppStore((s) => s.recording?.intoEditor != null);
  const hasTake = useAppStore((s) =>
    [s.recordedTake, ...s.queuedTakes].some((take) => take?.forEditor)
  );
  const startRecording = useAppStore((s) => s.startRecording);
  const recordInNewTerminal = useAppStore((s) => s.recordInNewTerminal);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  // An automation that answers output runs where that output shows (#6700).
  const runTab = useAppStore((s) =>
    saveRunTarget(
      activeTreeTabs(s),
      getActiveTab(s),
      draft.triggers.map((x) => x.trigger)
    )
  );
  const runTarget = runTab ? runTab.title || "Terminal" : null;
  const localSwitches = useLocalProcessSwitches();
  const aside = useAutomationEditor((s) => s.aside);
  const setAside = useAutomationEditor((s) => s.setAside);
  // A schedule editor opened from "When it runs" takes this dialog's place
  // (#7044): one dialog at a time. This one hides with its draft and comes
  // back where it was left, the focus on the control that opened it.
  const scheduleOpener = useAppStore(
    (s) => s.scheduleEditor?.fromAutomationEditor?.openerTestId ?? null
  );
  const [backFrom, setBackFrom] = useState<string | null>(null);
  if (scheduleOpener !== null && backFrom !== scheduleOpener) setBackFrom(scheduleOpener);
  // Only the return from the schedule editor starts there.
  if ((aside || recordingHere) && backFrom !== null) setBackFrom(null);
  // Read when the Modal's focus scope mounts, not before: the dialog body is
  // portalled in a later pass, so the control does not exist at render time. A
  // linked schedule that is gone falls back to Add trigger.
  const backRef = useMemo<RefObject<HTMLElement | null>>(() => {
    const find = (testId: string) =>
      document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    return {
      get current() {
        return backFrom === null ? null : (find(backFrom) ?? find("automation-editor-add-trigger"));
      },
    };
  }, [backFrom]);
  const takeForEditor = useAppStore((s) => s.takeForEditor);
  const [recorded, setRecorded] = useState<{ take: RecordedTake; uids: string[] } | null>(null);
  const [wentRecording, setWentRecording] = useState(false);
  const lastStepUid = useRef<string | null>(null);
  const recordRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!hasTake) return;
    const take = takeForEditor();
    if (!take) return;
    const { steps, uids } = insertRecording(draft.steps, take, lastStepUid.current);
    setDraft((d) => ({ ...d, steps }));
    setRecorded({ take, uids });
  }, [hasTake, takeForEditor, draft.steps]);

  useConnectionIdChanges((remap) => {
    setBase((b) => {
      const triggers = remapTriggerConnections(b.triggers, remap);
      return triggers === b.triggers ? b : { ...b, triggers };
    });
    setInitial((d) => remapDraftTriggers(d, remap));
    setDraft((d) => remapDraftTriggers(d, remap));
  });

  const allErrors = useMemo(() => draftErrors(draft), [draft]);
  const values = useMemo(() => draftValues(draft), [draft]);
  const { shown: errors, rootProps, revealAndFocus } = useRevealOnSave(allErrors, values);
  const dirty = scheduleAfterSave || draftContentKey(draft) !== draftContentKey(initial);
  const canSave = Object.keys(allErrors).length === 0;
  // A refused Save says "Not saved." before the line, as in every editor (#8327).
  const refusedSave = useRefusedSave(canSave);

  const patch = (change: Partial<AutomationDraft>) => setDraft((d) => ({ ...d, ...change }));
  const keysOnly = onlyTypesKeys(draft.steps) || draft.steps.length === 0;
  const showValues = draft.parameters.length > 0 || valuesOpen || !keysOnly;

  const stepEditor: StepEditorContextValue = useMemo(
    () => ({
      automations: automations.filter((a) => a.id !== automation.id),
      valueNames: draft.parameters.map((p) => p.name).filter(Boolean),
      errors,
      expanded,
      setExpanded: (uid, open) => setExpandedSet((prev) => toggled(prev, uid, open)),
      failureOpen,
      showFailure: (uid) => setFailureOpen((prev) => toggled(prev, uid, true)),
      openSettings: (category = "general") => {
        setAside(true);
        openSettingsTab({ category });
      },
      announce: setAnnouncement,
      stepNote,
      clearStepNote: (uid) => setStepNote((note) => (note?.uid === uid ? null : note)),
      renderStepList: (props) => <StepList {...props} />,
    }),
    [
      automations,
      automation.id,
      draft.parameters,
      errors,
      expanded,
      failureOpen,
      openSettingsTab,
      setAside,
      stepNote,
    ]
  );

  /** Open whatever hides an error, then show every error and focus the first. */
  const revealErrors = () => {
    flushSync(() => {
      const steps = stepsWithErrors(draft, allErrors);
      setExpandedSet((prev) => new Set([...prev, ...steps]));
      if (Object.keys(allErrors).some((path) => path.startsWith("triggers."))) setWhenOpen(true);
    });
    if (revealAndFocus()) return;
    // No field is invalid: the step list is empty. Offer "Add step".
    revealAddStep();
  };

  /** Open the step the save hint names (and the steps around it), focus its field. */
  const revealStep = (uid: string) => {
    flushSync(() => {
      const open = new Set<string>([uid]);
      visitStepDrafts(draft.steps, (step, ancestors) => {
        if (step.uid === uid) for (const a of ancestors) open.add(a.uid);
      });
      setExpandedSet((prev) => new Set([...prev, ...open]));
    });
    revealAndFocus(`[data-step-uid="${uid}"]`);
  };

  /** Scroll to the Name field and focus it, showing its error. */
  const revealName = () => {
    if (revealAndFocus(".automation-editor__head")) return;
    const name = document.getElementById("automation-editor-name");
    name?.scrollIntoView?.({ block: "center" });
    name?.focus();
  };

  /** Focus the add-step button: the list is empty. */
  const revealAddStep = () =>
    rootProps.ref.current
      ?.querySelector<HTMLElement>('[data-testid="automation-editor-add-step"]')
      ?.focus();

  /** Open When it runs and focus the first trigger field in error. */
  const revealTriggers = () => {
    flushSync(() => setWhenOpen(true));
    revealAndFocus('[data-testid="automation-editor-when"]');
  };

  /** Where a link of the still-needed line goes (#8080). */
  const goToMissing = (key: string) => {
    if (key === MISSING_KEY.name) revealName();
    else if (key === MISSING_KEY.stepList) revealAddStep();
    else if (key === MISSING_KEY.step && stepProblem) revealStep(stepProblem.uid);
    else if (key === MISSING_KEY.triggers) revealTriggers();
    else revealErrors();
  };

  // Save stays reachable while invalid (aria-disabled, not disabled): using it
  // then points at the problem instead of saving (#5917).
  const handleSave = (run: boolean) => {
    // A refused click returns no promise, so the Button shows no success
    // (#8325), and the footer starts with "Not saved." (#8327).
    if (!canSave) {
      refusedSave.markRefused();
      revealErrors();
      return;
    }
    // Refused anyway, and the footer says why.
    if (run && blockedBy !== null) return;
    // An untouched automation is not written again: its file keeps its bytes.
    // Except to say that an import in part was looked at.
    const changed =
      isNew ||
      draftContentKey(draft) !== draftContentKey(initial) ||
      (base.importedInPart?.length ?? 0) > 0;
    return onSave({
      automation: changed ? fromDraft(draft, base) : null,
      run,
      runTabId: runTab?.id ?? null,
      schedule: scheduleAfterSave,
    });
  };

  // Enter in Name, Description or Tags runs the primary action (#5755). The
  // fields of steps, triggers and values are list rows with Enter rules of their
  // own: Enter after typing a command must not run an unfinished automation.
  const handleKeyDown = useEditorKeyboard({
    onSubmit: () => primaryRef.current?.click(),
    onCancel: () => undefined,
    exemptSelector: "[data-enter-exempt]",
  });

  // Why running it would be refused, and the switch that would let it (#9092);
  // it can be saved.
  const blockedBy = useMemo(
    () => blockedSummary(draft.steps, (id) => automations.find((a) => a.id === id), localSwitches),
    [draft.steps, automations, localSwitches]
  );
  // The first step to fix is named in the hint, and linked (#6183, editor-4).
  const stepProblem = firstStepProblem(draft, allErrors);
  const missing = missingFields(allErrors, stepProblem);
  // A hotkey somebody else answers to is stored and never works.
  const deadHotkey = draft.triggers
    .flatMap(({ trigger }) =>
      trigger.kind === "hotkey" ? [hotkeyConflict(trigger.binding, stepEditor.automations)] : []
    )
    .find((conflict) => conflict !== null);
  // One draft for every question about what could start it.
  const current = useMemo(() => fromDraft(draft, base), [draft, base]);
  const find = (id: string) => automations.find((a) => a.id === id);
  const connectionName = (id: string) => connections.find((c) => c.id === id)?.name;
  const triggerBlockedBy = (trigger: AutomationTrigger) =>
    triggerBlocked(trigger, current, find, connectionName);
  const deadTrigger = draft.triggers
    .map(({ trigger }) => ({ trigger, reason: triggerBlockedBy(trigger) }))
    .find(({ reason }) => reason !== null);
  const footerNote =
    blockedBy?.text ??
    (deadTrigger
      ? tf("automation.startBlocked.one", {
          trigger: triggerKindLabel(deadTrigger.trigger.kind),
          reason: deadTrigger.reason ?? "",
        })
      : null) ??
    (deadHotkey
      ? `The hotkey will not work: ${deadHotkey.keys} is used by “${deadHotkey.user}”.`
      : null);

  const handleRecord = async (tabId: string | null) => {
    const intoEditor = draft.name.trim();
    const started =
      tabId === null
        ? await recordInNewTerminal({ intoEditor })
        : startRecording({ tabId, intoEditor });
    if (!started) return;
    setRecorded(null);
    setWentRecording(true);
    if (tabId !== null) showTerminal(tabId);
  };

  const storeSecrets = () => {
    if (!recorded) return;
    patch({ steps: withRecordedSecrets(draft.steps, recorded.take, recorded.uids) });
    setRecorded({ ...recorded, take: { ...recorded.take, secrets: [] } });
  };

  const waitsAt = useMemo(
    () => waitingStep(current, (id) => automations.find((a) => a.id === id)),
    [current, automations]
  );
  const stepUids = allUids(draft.steps);
  const anyExpanded = stepUids.some((uid) => expanded.has(uid));

  const whenSection = (
    <div data-enter-exempt>
      <EditorSection
        title="When it runs"
        summary={whenItRunsSummary({
          triggers: draft.triggers.map((x) => x.trigger),
          triggersEnabled: draft.triggersEnabled,
          schedules: isNew ? [] : linked,
          connectionName,
        })}
        open={whenOpen}
        onOpenChange={setWhenOpen}
        data-testid="automation-editor-when-toggle"
      >
        <WhenItRuns
          triggers={draft.triggers}
          triggersEnabled={draft.triggersEnabled}
          waitsAt={waitsAt}
          unattendedBlocked={unattendedStartBlocked(current, find)}
          blockedBy={triggerBlockedBy}
          automationId={isNew ? null : automation.id}
          scheduleAfterSave={scheduleAfterSave}
          errors={errors}
          onTriggersChange={(triggers) => patch({ triggers })}
          onTriggersEnabledChange={(triggersEnabled) => patch({ triggersEnabled })}
          onScheduleAfterSaveChange={setScheduleAfterSave}
        />
      </EditorSection>
    </div>
  );

  // Not rendered while recording, rather than closed: the focus is free at once.
  if (recordingHere || aside || scheduleOpener !== null) return null;

  return (
    <Modal
      open
      // Back from a schedule editor, start at what opened it (#7044); back
      // from a recording, where it was asked for.
      // Opened from a failed run, on the step that failed (#8295); from the
      // shortcut list, on its hotkey (#9776).
      initialFocusRef={
        backFrom !== null
          ? backRef
          : wentRecording
            ? recordRef
            : landOn !== null || atTriggers
              ? landRef
              : undefined
      }
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      dirty={dirty}
      dirtyNote={unsavedNote(stillNeededLine(missing)) ?? undefined}
      title={isNew ? "New automation" : "Edit automation"}
      description="Name the automation and list what it does, step by step"
      size="lg"
      data-testid="automation-editor-dialog"
      footer={
        <>
          {/* What is still missing, or why it cannot run, on its own row above
              the buttons: the connection editor's layout (#8080, #9665), with
              the same line, wording and links as every other editor. */}
          {missing.length > 0 ? (
            <ModalFootStatus>
              <InlineStatus
                kind="info"
                message={
                  <StillNeededMessage
                    lead={refusedSave.lead}
                    fields={missing}
                    onGoToField={goToMissing}
                    testIdPrefix="automation-editor-still-needed-"
                  />
                }
                testId="automation-editor-still-needed"
              />
            </ModalFootStatus>
          ) : footerNote !== null ? (
            <ModalFootStatus>
              <span
                // Why it cannot run, in view (the shared note's look, #8117).
                className="ui-modal__foot-note"
                data-testid="automation-editor-footer-note"
              >
                {footerNote}
                {blockedBy?.settings ? (
                  <>
                    {" "}
                    {/* The switch the note names, as the step's Open settings (#9092). */}
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => stepEditor.openSettings(blockedBy.settings ?? undefined)}
                      data-testid="automation-editor-footer-open-settings"
                    >
                      Open settings
                    </Button>
                  </>
                ) : null}
              </span>
            </ModalFootStatus>
          ) : null}
          {/* Routed through the Modal so a dirty form asks first. */}
          <ModalClose>
            <Button variant="secondary" data-testid="automation-editor-cancel">
              Cancel
            </Button>
          </ModalClose>
          {/* Save is the primary, on the right, in New and Edit. While
              something is missing both look unavailable, as the note says (live
              review editor-3), and stay reachable: a click shows it. */}
          <Button
            variant="secondary"
            className="automation-editor__save-run"
            onClick={() => handleSave(true)}
            aria-disabled={!canSave || blockedBy !== null}
            errorToast={false}
            data-testid="automation-editor-save-run"
          >
            {/* The terminal's name is cut in its middle: its end tells terminals
                apart ("pr-auto-ssh-…ec1a498c", #6700). */}
            <span className="automation-editor__save-run-label">
              {runTarget === null ? (
                "Save and run…"
              ) : (
                <>
                  <span className="automation-editor__save-run-verb">Save and run in </span>
                  <CutName text={runTarget} tooltip side="top" />
                </>
              )}
            </span>
          </Button>
          <Button
            ref={primaryRef}
            variant="primary"
            onClick={() => handleSave(false)}
            data-invalid={!canSave || undefined}
            aria-disabled={!canSave || undefined}
            errorToast={false}
            data-testid="automation-editor-save"
          >
            Save
          </Button>
        </>
      }
    >
      {/* One scroll container: the Modal body (#5637). */}
      <div
        className="automation-editor"
        // Not a control: it catches the editor's shortcuts bubbling up from its fields.
        role="presentation"
        data-testid="automation-editor-form"
        onKeyDown={handleKeyDown}
        {...rootProps}
      >
        {base.importedInPart?.length ? (
          <Callout tone="warning" data-testid="automation-editor-imported-part">
            {tf("automation.importedNote", { parts: describeLeftOut(base.importedInPart) })}
          </Callout>
        ) : null}
        <div className="automation-editor__head">
          <Field label="Name" htmlFor="automation-editor-name" error={errors.name}>
            <Input
              id="automation-editor-name"
              value={draft.name}
              error={Boolean(errors.name)}
              onChange={(e) => patch({ name: e.target.value })}
              placeholder="Automation name"
              data-testid="automation-editor-name"
            />
          </Field>
          <Field label="Description (optional)" htmlFor="automation-editor-description">
            <Input
              id="automation-editor-description"
              value={draft.description}
              onChange={(e) => patch({ description: e.target.value })}
              placeholder="What it does"
              maxLength={ITEM_DESCRIPTION_MAX_LENGTH}
              data-testid="automation-editor-description"
            />
          </Field>
        </div>

        <section
          className="automation-editor__section"
          aria-labelledby="automation-editor-steps-title"
          data-enter-exempt
          onFocusCapture={(e) => {
            lastStepUid.current = outermostStep(e.target) ?? lastStepUid.current;
          }}
        >
          <div className="automation-editor__steps-header">
            <h3 id="automation-editor-steps-title" className="automation-editor__section-title">
              Steps ({draft.steps.length})
            </h3>
            <span className="automation-editor__steps-spacer" />
            <RecordStepsButton ref={recordRef} onRecord={handleRecord} />
            {draft.steps.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setExpandedSet(new Set(anyExpanded ? [] : stepUids))}
                data-testid="automation-editor-steps-toggle-all"
              >
                {anyExpanded ? "Collapse all" : "Expand all"}
              </Button>
            )}
          </div>
          {draft.steps.length === 0 && (
            <p
              className={
                errors[STEP_LIST_ERROR]
                  ? "automation-editor__no-steps automation-editor__no-steps--error"
                  : "automation-editor__no-steps"
              }
              role={errors[STEP_LIST_ERROR] ? "alert" : undefined}
              data-testid="automation-editor-no-steps"
            >
              {errors[STEP_LIST_ERROR] ?? "No steps yet. Add the first one."}
            </p>
          )}
          {recorded && (
            <p
              className="automation-editor__recorded"
              role="status"
              data-testid="automation-editor-recorded"
            >
              {recordedNote(recorded.take)}
              {recorded.take.secrets.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={storeSecrets}
                  data-testid="automation-editor-recorded-keep-secrets"
                >
                  Store it unencrypted
                </Button>
              )}
            </p>
          )}
          <StepEditorProvider value={stepEditor}>
            <StepTree steps={draft.steps} onChange={(steps) => patch({ steps })} />
          </StepEditorProvider>
        </section>

        {/* One order for every automation (live review editor-6): the steps come
            first; the heading of When it runs names its triggers. */}
        {whenSection}

        {showValues && (
          <div data-enter-exempt>
            <EditorSection
              title="Ask for values when it runs"
              summary={draft.parameters.map((p) => p.label || p.name).join(", ") || undefined}
              open={valuesOpen}
              onOpenChange={setValuesOpen}
              data-testid="automation-editor-values-toggle"
            >
              <ParametersEditor
                parameters={draft.parameters}
                onChange={(parameters) => patch({ parameters })}
              />
            </EditorSection>
          </div>
        )}

        <EditorSection
          title="Tags"
          summary={draft.tags.trim() || undefined}
          open={tagsOpen}
          onOpenChange={setTagsOpen}
          data-testid="automation-editor-tags-toggle"
        >
          <Field label="Tags (optional, comma-separated)" htmlFor="automation-editor-tags">
            <Input
              id="automation-editor-tags"
              value={draft.tags}
              onChange={(e) => patch({ tags: e.target.value })}
              placeholder="ops, release"
              data-testid="automation-editor-tags"
            />
          </Field>
        </EditorSection>
        <LiveRegion message={announcement} data-testid="automation-editor-live" />
      </div>
    </Modal>
  );
}
