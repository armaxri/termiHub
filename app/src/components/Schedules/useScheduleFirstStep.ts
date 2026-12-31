import { useAutomationEditors } from "@/components/AutomationSidebar/useAutomationEditors";
import { t } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";

/** The step a schedule still waits on, while it cannot be saved yet. */
export interface ScheduleFirstStep {
  /** Which step: the test hooks end in it. */
  kind: "automation" | "connection";
  /** What is missing, as one sentence; also the reason New schedule is off. */
  needs: string;
  /** The step's label ("New automation"). */
  step: string;
  /** Takes the step. */
  onStep: () => void;
}

/**
 * What a new schedule still needs before it can be saved (#9987): a saved
 * automation first, then a saved connection to run it on (a broadcast group is
 * made of saved connections too). `null` while both exist.
 */
export function useScheduleFirstStep(): ScheduleFirstStep | null {
  const noAutomation = useAppStore((s) => s.automations.length === 0);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const { connections } = useProjectedConnections();
  const { newAutomation } = useAutomationEditors();
  if (noAutomation) {
    return {
      kind: "automation",
      needs: t("schedule.needs.automation"),
      step: t("schedule.newAutomation"),
      onStep: newAutomation,
    };
  }
  if (connections.length === 0) {
    return {
      kind: "connection",
      needs: t("schedule.needs.connection"),
      step: t("schedule.newConnection"),
      onStep: () => openConnectionEditorTab("new"),
    };
  }
  return null;
}
