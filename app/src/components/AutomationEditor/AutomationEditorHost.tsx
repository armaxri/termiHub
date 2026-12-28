import { useCallback, useEffect, useMemo, useState } from "react";
import { RunTargetsDialog } from "@/components/Automations/RunTargetsDialog";
import {
  showHistoryInSidebar,
  showRunOutputInSidebar,
  useAutomationSections,
} from "@/components/AutomationSidebar/automationSections";
import { toast } from "@/components/ui";
import { getActiveTab, useAppStore } from "@/store/appStore";
import {
  EDIT_AUTOMATION_EVENT,
  RUN_AUTOMATION_AGAIN_EVENT,
  SHOW_AUTOMATION_RUNS_EVENT,
  SHOW_RUN_OUTPUT_EVENT,
  type AutomationEventDetail,
} from "@/store/slices/automationRunActions";
import { AutomationEditorDialog, type AutomationSaveRequest } from "./AutomationEditorDialog";
import { useAutomationEditor } from "./automationEditorStore";

/**
 * App-level host of the automation editor (#5818, slice 8): it stores what the
 * editor saves, then runs or schedules it when asked to.
 */
export function AutomationEditorHost() {
  const editing = useAutomationEditor((s) => s.editing);
  const close = useAutomationEditor((s) => s.close);
  const automations = useAppStore((s) => s.automations);
  const saveAutomation = useAppStore((s) => s.saveAutomationToBackend);
  const runAutomation = useAppStore((s) => s.runAutomation);
  const openScheduleEditor = useAppStore((s) => s.openScheduleEditor);
  // "Save and run" without an active terminal asks where, as the row's Run does.
  const [runOnId, setRunOnId] = useState<string | null>(null);
  // Run again… of a run that failed on some terminals picks only those (#8583).
  const [runOnPick, setRunOnPick] = useState<string[] | undefined>(undefined);
  const runOnItems = useMemo(() => {
    const automation = automations.find((a) => a.id === runOnId);
    return automation
      ? [{ id: automation.id, name: automation.name, stepCount: automation.steps.length }]
      : [];
  }, [automations, runOnId]);

  const openEditor = useAutomationEditor((s) => s.open);
  // A failed run's toast asks for its automation's editor or runs (#6026).
  useEffect(() => {
    const idOf = (e: Event) => (e as CustomEvent<AutomationEventDetail>).detail.automationId;
    const onEdit = (e: Event) => {
      const id = idOf(e);
      const automation = useAppStore.getState().automations.find((a) => a.id === id);
      // At the step that failed, when the toast names one (#8295).
      const step = (e as CustomEvent<AutomationEventDetail>).detail.step;
      if (automation) openEditor(automation, false, step ? { step } : undefined);
      else toast.failure({ title: "Couldn't open the automation", reason: "It no longer exists." });
    };
    // At the run the toast is about, opened and focused (#9162).
    const onRuns = (e: Event) =>
      showHistoryInSidebar(idOf(e), (e as CustomEvent<AutomationEventDetail>).detail.runId);
    const onAgain = (e: Event) => {
      setRunOnPick((e as CustomEvent<AutomationEventDetail>).detail.targetTabIds);
      setRunOnId(idOf(e));
    };
    window.addEventListener(RUN_AUTOMATION_AGAIN_EVENT, onAgain);
    window.addEventListener(EDIT_AUTOMATION_EVENT, onEdit);
    window.addEventListener(SHOW_AUTOMATION_RUNS_EVENT, onRuns);
    // A run's "Show output" asks for its program's output panel (#8584).
    window.addEventListener(SHOW_RUN_OUTPUT_EVENT, showRunOutputInSidebar);
    return () => {
      window.removeEventListener(SHOW_RUN_OUTPUT_EVENT, showRunOutputInSidebar);
      window.removeEventListener(RUN_AUTOMATION_AGAIN_EVENT, onAgain);
      window.removeEventListener(EDIT_AUTOMATION_EVENT, onEdit);
      window.removeEventListener(SHOW_AUTOMATION_RUNS_EVENT, onRuns);
    };
  }, [openEditor]);

  const save = useCallback(
    async ({ automation, run, runTabId, schedule }: AutomationSaveRequest) => {
      const id = useAutomationEditor.getState().editing?.automation.id;
      if (!id) return;
      if (automation) {
        try {
          await saveAutomation(automation);
        } catch (err) {
          // Keep the dialog open so the edits are not lost on a failed save.
          toast.failure({ title: `Couldn't save automation`, reason: err });
          throw err;
        }
      }
      close();
      if (automation) useAutomationSections.getState().markSaved(id);
      if (run) {
        // In the terminal the footer named (#6700): the watched one, for an
        // automation that answers output, when it is not the active one.
        const active = getActiveTab(useAppStore.getState());
        if (runTabId && runTabId !== active?.id) {
          void runAutomation(id, { targetTabIds: [runTabId] });
        } else if (active?.contentType === "terminal") {
          void runAutomation(id);
        } else {
          setRunOnPick(undefined);
          setRunOnId(id);
        }
      }
      if (schedule) openScheduleEditor({ action: { kind: "automation", automationId: id } });
    },
    [close, saveAutomation, runAutomation, openScheduleEditor]
  );

  return (
    <>
      {editing && (
        <AutomationEditorDialog
          key={editing.automation.id}
          automation={editing.automation}
          isNew={editing.isNew}
          step={editing.step}
          atTriggers={editing.triggers}
          onClose={close}
          onSave={save}
        />
      )}
      <RunTargetsDialog
        open={runOnId !== null}
        automations={runOnItems}
        emptyText="This automation no longer exists."
        pickTabIds={runOnPick}
        onOpenChange={(open) => {
          if (!open) setRunOnId(null);
        }}
        onRun={(id, targetTabIds, { parallel }) =>
          void runAutomation(id, { targetTabIds, parallel })
        }
      />
    </>
  );
}
