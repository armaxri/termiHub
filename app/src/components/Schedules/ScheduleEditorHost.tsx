import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { useAutomationEditor } from "@/components/AutomationEditor/automationEditorStore";
import { useAutomationSections } from "@/components/AutomationSidebar/automationSections";
import { useAutomationEditors } from "@/components/AutomationSidebar/useAutomationEditors";
import { toast } from "@/components/ui";
import type { ScheduleInput, ScheduleRule } from "@/types/schedule";
import { t, tf } from "@/i18n/catalog";
import { previewScheduleNextRun } from "@/services/scheduleApi";
import { ScheduleEditorDialog } from "./ScheduleEditorDialog";
import { ScheduleSwitchOn } from "./ScheduleSwitchOn";
import { useScheduleLabels } from "./useScheduleLabels";
import { clock } from "@/utils/clock";

/** The "saved, switched off" message of one schedule: one at a time, and taken back by id. */
function savedOffToastId(scheduleId: string): string {
  return `schedule-saved-off-${scheduleId}`;
}

/**
 * App-level host of the schedule editor, so it can be opened from
 * the schedules list and from any automation row.
 */
export function ScheduleEditorHost() {
  const editor = useAppStore((s) => s.scheduleEditor);
  const schedules = useAppStore((s) => s.schedules);
  const saveSchedule = useAppStore((s) => s.saveSchedule);
  const setScheduleEnabled = useAppStore((s) => s.setScheduleEnabled);
  const openAutomationEditor = useAutomationEditor((s) => s.open);
  const { newAutomation } = useAutomationEditors();
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  // Saved to be switched on: the hosts are still to be confirmed.
  const [switchOnId, setSwitchOnId] = useState<string | null>(null);
  const closeScheduleEditor = useAppStore((s) => s.closeScheduleEditor);
  const { automations, connections, groups } = useScheduleLabels();
  // Schedules whose "saved, switched off" message still shows (live review
  // automations-1): it goes as soon as the schedule is on, however it was
  // switched on, so the screen never says both.
  const offMessages = useRef(new Set<string>());
  useEffect(() => {
    for (const id of offMessages.current) {
      const schedule = schedules.find((s) => s.id === id);
      if (schedule && !schedule.enabled) continue;
      toast.dismiss(savedOffToastId(id));
      offMessages.current.delete(id);
    }
  }, [schedules]);

  const existing = editor?.scheduleId
    ? (schedules.find((s) => s.id === editor.scheduleId) ?? null)
    : null;
  const input: ScheduleInput | null = useMemo(
    () =>
      existing
        ? // Every editable field (#5983): one the editor is not given is lost on
          // save. The type names them all, so a new field fails to compile here.
          ({
            id: existing.id,
            name: existing.name,
            description: existing.description,
            action: existing.action,
            targets: existing.targets,
            rule: existing.rule,
            missedRuns: existing.missedRuns,
            connectIfNeeded: existing.connectIfNeeded,
          } satisfies { [K in keyof Required<ScheduleInput>]: ScheduleInput[K] })
        : null,
    [existing]
  );
  const paused = useAppStore((s) => s.schedulesPaused);
  const existingId = existing?.id ?? null;
  const preview = useCallback(
    (rule: ScheduleRule) => previewScheduleNextRun(existingId, rule),
    [existingId]
  );
  const scheduleId = existing?.id ?? editor?.draftId ?? "";
  const fromEditor = editor?.fromAutomationEditor !== undefined;

  const handleSave = useCallback(
    async (next: ScheduleInput, { switchOn }: { switchOn: boolean }) => {
      try {
        const saved = await saveSchedule(next);
        closeScheduleEditor();
        const sections = useAutomationSections.getState();
        sections.setSchedulesOpen(true);
        sections.markScheduleSaved(saved.id);
        // The saved row shows in the Schedules list (#5859). One that is off
        // will not run, which the user must know after saving it.
        if (!saved.enabled && switchOn) {
          // The first time asks which hosts; after that the switch just switches.
          if (!saved.confirmedAt) setSwitchOnId(saved.id);
          else await setScheduleEnabled(saved.id, true, false);
        } else if (!saved.enabled) {
          // After the editor closed: its own status line would take the message
          // with it.
          clock.setTimeout(() => {
            offMessages.current.add(saved.id);
            // toast-policy: explains-outcome — the schedule was saved but will not run yet
            toast.info(tf("schedule.saved.off", { name: saved.name }), {
              id: savedOffToastId(saved.id),
              description: t("schedule.saved.offHint"),
              action: {
                label: t("schedule.switchOn"),
                testId: "schedule-saved-switch-on",
                onClick: () => setSwitchOnId(saved.id),
              },
            });
          }, 0);
        }
      } catch (err) {
        toast.failure({ title: `Couldn't save schedule`, reason: err });
        throw err;
      }
    },
    [saveSchedule, setScheduleEnabled, closeScheduleEditor]
  );

  return (
    <>
      <ScheduleEditorDialog
        open={editor !== null}
        scheduleId={scheduleId}
        schedule={input}
        initialAction={editor?.action}
        automations={automations}
        connections={connections}
        groups={groups}
        enabled={existing?.enabled === true}
        paused={paused}
        previewNextRun={preview}
        onOpenChange={(open) => {
          if (!open) closeScheduleEditor();
        }}
        onSave={handleSave}
        // From the automation editor it is open in that editor's place (#7044):
        // Back returns to it, so there is no second way to open it.
        onEditAutomation={
          fromEditor ? undefined : (automation) => openAutomationEditor(automation, false)
        }
        // A fresh profile (#9987): the missing step, in the dialog's place.
        onNewAutomation={() => {
          closeScheduleEditor();
          newAutomation();
        }}
        onNewConnection={() => {
          closeScheduleEditor();
          openConnectionEditorTab("new");
        }}
        startAtConnections={editor?.startAtConnections}
        backLabel={fromEditor ? "Back to the automation" : undefined}
      />
      <ScheduleSwitchOn
        schedule={schedules.find((s) => s.id === switchOnId) ?? null}
        onDone={() => setSwitchOnId(null)}
      />
    </>
  );
}
