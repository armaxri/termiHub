import type { ReactNode } from "react";
import type { EditorField } from "@/components/ServiceEditor/editorView";
import { MiddleEllipsis } from "@/components/ServiceListItem/MiddleEllipsis";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { openExternalUrl } from "@/services/openExternalUrl";
import { ActionIcon, StepIcon } from "@/components/ServiceListItem";
import { Button, ConfirmDialog, StatusDot } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useAppStore } from "@/store/appStore";
import type { ServiceEvent } from "@/types/generated/ServiceEvent";
import { fireAndForget } from "@/utils/frontendLog";
import { hostChoice } from "@/utils/hostChoice";
import { isAgentHost } from "@/utils/runLocation";
import { TunnelDiagram } from "@/components/TunnelEditor/TunnelDiagram";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { tunnelPortMapping } from "@/utils/tunnelSummary";
import { serverUrl } from "@/components/ServicesSidebar/serverRowTooltip";
import { failingGlyph, failureGlyph } from "@/components/Sidebar/wordMark";
import { MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import {
  serviceFails,
  serviceLeadStep,
  type ServiceAction,
  type ServiceActionId,
  type ServiceKind,
  type ServiceModel,
  type ServiceNextStep,
} from "@/utils/serviceModel";
import { ServerAccessLog, hostAgentFor } from "./ServerAccessLog";
import {
  ACTIVITY_ACTIONS,
  activityCopyHeader,
  counters,
  eventLines,
  eventsCopyText,
  eventsNote,
  howToUse,
  sinceOf,
  tunnelRouteText,
} from "./activityText";
import { CopyLogButton } from "./CopyLogButton";
import { useServiceActivity } from "./useServiceActivity";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./ServiceActivity.css";

interface ServiceActivityProps {
  model: ServiceModel;
  events: readonly ServiceEvent[];
  onAction: (id: ServiceActionId) => void | Promise<void>;
  onNextStep: (step: ServiceNextStep) => void | Promise<void>;
  /** A tunnel's path with the part that fails (#6028, slice 10). */
  path?: ReactNode;
  /** The path or address the copied "What happened" names (#10151). */
  route?: string;
  /** The access log of a file server. */
  children?: ReactNode;
}

/**
 * The Activity of a service (#6028, slice 9), one view for both kinds: its state
 * and since when, what to do, the address and how to use it, four counters, then
 * what happened and, for a file server, its requests.
 */
function ServiceActivity({
  model,
  events,
  onAction,
  onNextStep,
  path,
  route,
  children,
}: ServiceActivityProps) {
  const { address } = model;
  const offered = model.actions.filter((action) => ACTIVITY_ACTIONS.has(action.id));
  const since = sinceOf(model, events);
  const use = howToUse(model);
  const lines = eventLines(model.kind, events);
  // The step that clears the reason is the button, in Retry's place (#7874);
  // while it runs but fails, the step that makes it work (#8499).
  const fix = serviceLeadStep(model);
  const steps = model.nextSteps.filter((step) => step !== fix);
  const take = (step: ServiceNextStep) =>
    fireAndForget(Promise.resolve(onNextStep(step)), `${step.id} ${model.id}`);

  const perform = (id: ServiceActionId): void | Promise<void> => {
    if (id === "copyAddress") return address?.copy ? writeClipboard(address.copy) : undefined;
    if (id === "openInBrowser") {
      const url = address?.copy;
      if (url) fireAndForget(openExternalUrl(url), `open ${url} in browser`);
      return;
    }
    return onAction(id);
  };

  const button = (action: ServiceAction) => (
    <Button
      key={action.id}
      variant={!fix && action.id === offered[0]?.id ? "secondary" : "ghost"}
      size="sm"
      icon={<ActionIcon id={action.id} size={ICON_SIZE.xs} />}
      // Copy changes nothing else on screen.
      successFlash={action.id === "copyAddress"}
      onClick={() => perform(action.id)}
      opensExternal={action.id === "openInBrowser"}
      data-testid={`service-activity-action-${action.id}`}
    >
      {action.label}
    </Button>
  );

  return (
    <section
      className="service-activity"
      aria-label={tf("service.activity.label", { name: model.name })}
      data-testid="service-activity"
    >
      <div className="service-activity__state">
        {/* It runs but fails (#8499): its row's warning triangle, never the green dot.
            It failed (#8788): its row's crossed octagon, never a red dot alone. */}
        {serviceFails(model) ? (
          <span className="service-activity__failing" data-testid="service-activity-failing">
            {failingGlyph()}
          </span>
        ) : model.state === "error" ? (
          <span className="service-activity__failing" data-testid="service-activity-failed">
            {failureGlyph(MEANING_TONE_CLASS.failure)}
          </span>
        ) : (
          <StatusDot {...model.dot} />
        )}
        <span className="service-activity__state-word" data-testid="service-activity-state">
          {model.stateLabel}
        </span>
        {since && (
          <span className="service-activity__muted" data-testid="service-activity-since">
            {since}
          </span>
        )}
        <span className="service-activity__actions">
          {fix && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => take(fix)}
              data-testid={`service-activity-next-${fix.id}`}
            >
              {fix.label}
            </Button>
          )}
          {offered.filter(({ id }) => id !== "copyAddress" && id !== "openInBrowser").map(button)}
        </span>
      </div>
      {model.reason && (
        <p className="service-activity__reason" role="status" data-testid="service-activity-reason">
          {model.reason}
        </p>
      )}
      {/* The other steps on their own row under the reason, each a small Button
          with its icon, as the row's menu draws it (#8415, #8788). */}
      {steps.length > 0 && (
        <div className="service-activity__steps" data-testid="service-activity-steps">
          {steps.map((step) => (
            <Button
              key={step.id}
              variant="ghost"
              size="sm"
              icon={<StepIcon id={step.id} size={ICON_SIZE.xs} />}
              onClick={() => take(step)}
              data-testid={`service-activity-next-${step.id}`}
            >
              {step.label}
            </Button>
          ))}
        </div>
      )}
      {model.failing && path}
      {address?.copy && (
        <div className="service-activity__address">
          {/* One line, never broken inside the host (#6117). */}
          {/* A cut address names itself in the shared tooltip (#9821). */}
          <code className="service-activity__url" data-testid="service-activity-address">
            <MiddleEllipsis text={address.copy} />
          </code>
          {offered.filter(({ id }) => id === "copyAddress" || id === "openInBrowser").map(button)}
          <p className="service-activity__muted" data-testid="service-activity-reach">
            {address.on
              ? tf("service.activity.reachOn", { machine: address.on, reach: address.reach })
              : tf("service.activity.reach", { reach: address.reach })}
          </p>
          {use && (
            <p className="service-activity__use" data-testid="service-activity-use">
              {use}
            </p>
          )}
        </div>
      )}
      <dl className="service-activity__counters">
        {counters(model).map((counter) => (
          <div key={counter.id} className="service-activity__counter">
            <dt>{counter.label}</dt>
            <dd data-testid={`service-activity-counter-${counter.id}`}>{counter.value}</dd>
          </div>
        ))}
      </dl>
      {/* Copy in the heading's row, the request log's own (#10151). */}
      <div className="service-activity__heading-row">
        <h3 className="service-activity__heading">{t("service.activity.events")}</h3>
        {lines.length > 0 && (
          <CopyLogButton
            text={() => eventsCopyText(activityCopyHeader(model, route), lines)}
            ariaLabel={t("service.activity.events.copy.label")}
            copied={t("service.activity.events.copied")}
            log="events"
            testId="service-activity-events-copy"
          />
        )}
      </div>
      <p className="service-activity__muted">{eventsNote(model)}</p>
      {lines.length === 0 ? (
        <p className="service-activity__muted" data-testid="service-activity-no-events">
          {t("service.activity.events.none")}
        </p>
      ) : (
        <ol className="service-activity__events" data-testid="service-activity-events">
          {lines.map((line, index) => (
            <li
              key={line.key}
              className="service-activity__event"
              data-testid={`service-activity-event-${index}`}
            >
              <span className="service-activity__time">{line.time}</span>
              {/* A failed start draws the failure glyph, as the state line (#8788). */}
              {line.state === "error" ? (
                <span
                  className="service-activity__failing"
                  data-testid={`service-activity-event-${index}-failed`}
                >
                  {failureGlyph(MEANING_TONE_CLASS.failure)}
                </span>
              ) : (
                <StatusDot {...line.dot} pulse={false} size="sm" />
              )}
              <span className="service-activity__event-word">{line.label}</span>
              {line.reason && <span className="service-activity__muted">{line.reason}</span>}
            </li>
          ))}
        </ol>
      )}
      {children && (
        <>
          <h3 className="service-activity__heading">{t("service.activity.requests")}</h3>
          {children}
        </>
      )}
    </section>
  );
}

/** The Activity sub-tab of the editor of a saved service, with what it does. */
export function ServiceActivityView({
  kind,
  id,
  onEdit,
}: {
  kind: ServiceKind;
  id: string;
  onEdit: (field?: EditorField) => void;
}) {
  const { model, events, onAction, onNextStep, confirmProps } = useServiceActivity(
    kind,
    id,
    onEdit
  );
  const server = useAppStore((s) =>
    kind === "fileServer" ? s.embeddedServers.find((item) => item.id === id) : undefined
  );
  const tunnel = useAppStore((s) =>
    kind === "tunnel" ? s.tunnels.find((item) => item.id === id) : undefined
  );
  const { remoteAgents } = useProjectedAgents();
  const { connections } = useProjectedConnections();
  const serverName = tunnel
    ? connections.find((c) => c.id === tunnel.sshConnectionId)?.name
    : undefined;
  if (!model) return null;
  const tunnelHost = tunnel ? hostChoice(tunnel.host) : undefined;
  const agentName =
    tunnelHost && isAgentHost(tunnelHost)
      ? (remoteAgents.find((a) => a.id === tunnelHost.agentId)?.name ?? tunnelHost.agentId)
      : undefined;
  return (
    <>
      <ServiceActivity
        model={model}
        events={events}
        onAction={onAction}
        onNextStep={onNextStep}
        route={
          tunnel
            ? tunnelRouteText(tunnel.tunnelType.type, tunnelPortMapping(tunnel), serverName)
            : server && serverUrl(server)
        }
        path={
          tunnel && (
            <TunnelDiagram
              tunnelType={tunnel.tunnelType}
              agentName={agentName}
              failing={model.failing}
              serverName={serverName}
            />
          )
        }
      >
        {server && (
          <ServerAccessLog
            serverId={id}
            live={model.state === "running"}
            hostAgent={hostAgentFor(hostChoice(server.host), remoteAgents)}
          />
        )}
      </ServiceActivity>
      <ConfirmDialog {...confirmProps} confirmVariant="danger" />
    </>
  );
}
