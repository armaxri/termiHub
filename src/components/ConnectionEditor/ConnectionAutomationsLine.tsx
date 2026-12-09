import { Fragment, useMemo } from "react";
import { useAutomationEditor } from "@/components/AutomationEditor/automationEditorStore";
import { Button } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { connectAutomations } from "@/utils/automationDependents";

/** Props of {@link ConnectionAutomationsLine}. */
export interface ConnectionAutomationsLineProps {
  /** The saved connection being edited. */
  connectionId: string;
}

/**
 * "When it connects: runs “Nightly cleanup”" in the connection editor (#7159).
 * The automation names the connection in its On connect trigger, so the
 * connection says so too; each name opens that automation's editor, where
 * When it runs is changed or the trigger removed. Renders nothing when no
 * armed automation runs on connect.
 */
export function ConnectionAutomationsLine({ connectionId }: ConnectionAutomationsLineProps) {
  const automations = useAppStore((s) => s.automations);
  const openEditor = useAutomationEditor((s) => s.open);
  const running = useMemo(
    () => connectAutomations(automations, connectionId),
    [automations, connectionId]
  );
  if (running.length === 0) return null;
  return (
    <p className="settings-form__hint" data-testid="connection-editor-connect-automations">
      When it connects: runs{" "}
      {running.map((automation, index) => (
        <Fragment key={automation.id}>
          {index > 0 && ", "}
          <Button
            variant="link"
            className="connection-editor__automation-link"
            onClick={() => openEditor(automation, false)}
            aria-label={`Edit automation “${automation.name}”`}
            data-testid={`connection-editor-connect-automation-${automation.id}`}
          >
            {`“${automation.name}”`}
          </Button>
        </Fragment>
      ))}
    </p>
  );
}
