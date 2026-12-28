import { useCallback } from "react";
import { useAutomationEditor } from "@/components/AutomationEditor";
import { newId } from "@/services/transport/ids";
import { useAppStore } from "@/store/appStore";
import type { FailedStep } from "@/store/slices/automationRunActions";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationStep } from "@/types/generated/AutomationStep";

/** A new automation that is not stored yet; the backend stamps its timestamps. */
function blankAutomation(steps: AutomationStep[], folderId?: string): Automation {
  return {
    id: newId("automation"),
    name: "",
    tags: [],
    steps,
    triggers: [],
    createdAt: "",
    updatedAt: "",
    ...(folderId ? { folderId } : {}),
  };
}

/** Result of {@link useAutomationEditors}. */
export interface AutomationEditors {
  /**
   * Create an automation: the editor opens with no steps and offers the first
   * one, "Type keys" among them, and recording (#8297). Every "New automation"
   * entry uses this, so none asks for a kind up front.
   */
  newAutomation: () => void;
  /** The same, saved into the folder whose menu made it (#9823). */
  newAutomationIn: (folderId: string) => void;
  /** Create an automation that runs `automationId` as its first step. */
  newFromAutomation: (automationId: string) => void;
  /** Edit a stored automation, at `step` when given (a failed run's, #9304). */
  edit: (automationId: string, step?: FailedStep) => void;
}

/** The ways the sidebar opens the one automation editor (#5818, slice 7). */
export function useAutomationEditors(): AutomationEditors {
  const automations = useAppStore((s) => s.automations);
  const open = useAutomationEditor((s) => s.open);

  const newAutomation = useCallback(() => open(blankAutomation([]), true), [open]);
  const newAutomationIn = useCallback(
    (folderId: string) => open(blankAutomation([], folderId), true),
    [open]
  );

  const newFromAutomation = useCallback(
    (automationId: string) => {
      const source = automations.find((a) => a.id === automationId);
      if (!source) return;
      const blank = blankAutomation([{ kind: "run-automation", automationId: source.id }]);
      const automation = { ...blank, name: source.name, tags: source.tags };
      if (source.description !== undefined) automation.description = source.description;
      open(automation, true);
    },
    [automations, open]
  );

  const edit = useCallback(
    (automationId: string, step?: FailedStep) => {
      const automation = automations.find((a) => a.id === automationId);
      if (automation) open(automation, false, step ? { step } : undefined);
    },
    [automations, open]
  );

  return { newAutomation, newAutomationIn, newFromAutomation, edit };
}
