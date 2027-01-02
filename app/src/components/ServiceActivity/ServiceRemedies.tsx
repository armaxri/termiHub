import type { ReactNode } from "react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useEditorViews, type EditorField } from "@/components/ServiceEditor/editorView";
import { Button, TruncatedText } from "@/components/ui";
import { told, useServiceNextStep } from "@/hooks/useServiceNextStep";
import { t, tf } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import { serviceLeadStep, type ServiceModel, type ServiceNextStep } from "@/utils/serviceModel";
import { fireAndForget } from "@/utils/frontendLog";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { ServiceCells } from "@/components/OpenConnections/ConnectionRow";

interface ServiceRemediesProps {
  model: ServiceModel;
  /** The tunnel's SSH connection, for "Edit connection" and "Open a terminal". */
  sshConnectionId?: string;
  /** Before a step leaves this place for the service's editor. */
  onLeave?: () => void;
  /** Start it again after an error: after the fix, if it has one (#7874). */
  onRetry?: () => Promise<void>;
  /** Its Stop, Stop pair or Stop when back: the run control's cell, with Retry. */
  stop?: ReactNode;
}

/**
 * The next steps of a service and its Activity, outside the Services view: in
 * Open connections (#6028, slice 10). The same steps as its row and its Activity.
 * Each kind of button has its column on the row's grid (#9040): the steps, the
 * lead one first and the one bordered button, then Activity, then the run
 * control (Retry, Stop, Stop when back), quiet whenever a step leads.
 */
export function ServiceRemedies({
  model,
  sshConnectionId,
  onLeave,
  onRetry,
  stop,
}: ServiceRemediesProps) {
  const showIn = useEditorViews((s) => s.show);
  const openTunnelEditorTab = useAppStore((s) => s.openTunnelEditorTab);
  const openServerEditorTab = useAppStore((s) => s.openServerEditorTab);
  const reconnectTunnel = useAppStore((s) => s.reconnectTunnel);
  const restartEmbeddedServer = useAppStore((s) => s.restartEmbeddedServer);

  const open = (view: "settings" | "activity", field?: EditorField) => {
    onLeave?.();
    showIn(model.id, view, field);
    if (model.kind === "tunnel") openTunnelEditorTab(model.id);
    else openServerEditorTab(model.id);
  };
  const take = useServiceNextStep(model, {
    edit: (_id, field) => open("settings", field),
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
  // The first step has the lead column; any others are quiet, on their own
  // line, so the columns keep their width (#9040).
  const stepButton = (step: ServiceNextStep) => (
    <Button
      key={step.id}
      variant={step === fix ? "secondary" : "ghost"}
      size="sm"
      onClick={() => fireAndForget(Promise.resolve(take(step)), `${step.id} ${model.id}`)}
      data-testid={`${ids}-next-${step.id}`}
    >
      {/* The label is the button's name; a cut one shows in the shared tooltip (#9821). */}
      <TruncatedText className="oc-row__step-label">{step.label}</TruncatedText>
    </Button>
  );
  return (
    <ServiceCells
      lead={
        <span className="oc-row__remedies" data-testid={`${ids}-remedies`}>
          {steps.slice(0, 1).map(stepButton)}
        </span>
      }
      more={
        steps.length > 1 && (
          <span className="oc-row__remedies" data-testid={`${ids}-more-steps`}>
            {steps.slice(1).map(stepButton)}
          </span>
        )
      }
      activity={
        <Button
          variant="ghost"
          size="sm"
          icon={<MEANING_ICONS.serviceActivity size={ICON_SIZE.xs} />}
          onClick={() => open("activity")}
          data-testid={`${ids}-activity`}
        >
          {t("service.action.activity")}
        </Button>
      }
      run={
        (retry || stop) && (
          <>
            {retry}
            {stop}
          </>
        )
      }
    />
  );
}
