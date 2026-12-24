import {} from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useEditorViews } from "@/components/ServiceEditor/editorView";
import { Button } from "@/components/ui";
import { told, useServiceNextStep } from "@/hooks/useServiceNextStep";
import { t, tf } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import { serviceLeadStep, type ServiceModel } from "@/utils/serviceModel";
import { fireAndForget } from "@/utils/frontendLog";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface ServiceRemediesProps {
  model: ServiceModel;
  /** The tunnel's SSH connection, for "Edit connection" and "Open a terminal". */
  sshConnectionId?: string;
  /** Before a step leaves this place for the service's editor. */
  onLeave?: () => void;
  /** Start it again after an error: after the fix, if it has one (#7874). */
  onRetry?: () => Promise<void>;
}

/**
 * The next steps of a service and its Activity, outside the Services view: in
 * Open connections (#6028, slice 10). The same steps as its row and its Activity.
 */
export function ServiceRemedies({
  model,
  sshConnectionId,
  onLeave,
  onRetry,
}: ServiceRemediesProps) {
  const showIn = useEditorViews((s) => s.show);
  const openTunnelEditorTab = useAppStore((s) => s.openTunnelEditorTab);
  const openServerEditorTab = useAppStore((s) => s.openServerEditorTab);
  const reconnectTunnel = useAppStore((s) => s.reconnectTunnel);
  const restartEmbeddedServer = useAppStore((s) => s.restartEmbeddedServer);

  const open = (view: "settings" | "activity") => {
    onLeave?.();
    showIn(model.id, view);
    if (model.kind === "tunnel") openTunnelEditorTab(model.id);
    else openServerEditorTab(model.id);
  };
  const take = useServiceNextStep(model, {
    edit: () => open("settings"),
    // Another port is a change to look at: in its editor.
    listenOn: () => open("settings"),
    sshConnectionId,
    // Applies the saved changes (#6774).
    restart: (id) =>
      model.kind === "tunnel"
        ? reconnectTunnel(id)
        : told("restart", model.name, restartEmbeddedServer(id), { kind: model.kind, id }),
  });

  const ids = `oc-service-${model.id}`;
  // The step that clears the reason is the button and comes first; Retry, which
  // fails again until it is done, follows as a quiet one (#7874). While it runs
  // but fails, the step that makes it work is the button (#8499).
  const fix = serviceLeadStep(model);
  const steps = fix ? [fix, ...model.nextSteps.filter((step) => step !== fix)] : model.nextSteps;
  const retry = onRetry && (
    <Button
      variant={fix ? "ghost" : "secondary"}
      size="sm"
      onClick={onRetry}
      aria-label={tf("service.action.retry.named", { name: model.name })}
      data-testid="oc-row-retry"
    >
      {t("service.action.retry")}
    </Button>
  );
  return (
    <span className="oc-row__remedies" data-testid={`${ids}-remedies`}>
      {!fix && retry}
      {steps.map((step) => (
        <Button
          key={step.id}
          variant={step === fix ? "secondary" : "ghost"}
          size="sm"
          onClick={() => fireAndForget(Promise.resolve(take(step)), `${step.id} ${model.id}`)}
          data-testid={`${ids}-next-${step.id}`}
        >
          {step.label}
        </Button>
      ))}
      {fix && retry}
      <Button
        variant="ghost"
        size="sm"
        icon={<MEANING_ICONS.serviceActivity size={ICON_SIZE.xs} />}
        onClick={() => open("activity")}
        data-testid={`${ids}-activity`}
      >
        {t("service.action.activity")}
      </Button>
    </span>
  );
}
