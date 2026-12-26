import type { WindowCloseService } from "@/types/window";
import type { ServiceModel } from "@/utils/serviceModel";
import { serviceStateLabel } from "@/utils/serviceState";
import { ServiceKindGlyph } from "@/components/ServiceListItem/ServiceKindGlyph";
import { useServiceEntries } from "@/components/ServicesSidebar/useServiceEntries";
import {
  ConnectionRow,
  serviceLines,
  type BadgeVariant,
} from "@/components/OpenConnections/ConnectionRow";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { countOf } from "@/utils/joinWords";

/**
 * The services quitting stops (#6028, question 2), each in the row Open
 * connections draws for it (#8502): its kind's glyph, its plain name, where it
 * runs, its address and who is connected, and its state. Read-only: the
 * dialog's buttons decide, and its header says once that they stop. Stop all
 * lists who it cuts off in the same rows (#9040).
 */
export function QuitServiceRows({
  services,
  testIdPrefix = "close-window-decision-service",
}: {
  services: readonly WindowCloseService[];
  /** Each row's test id is this prefix, a dash and its service's key. */
  testIdPrefix?: string;
}) {
  // The rows show the address, as Open connections does.
  const { entries } = useServiceEntries(true);
  const models = new Map(entries.map(({ model }) => [model.id, model]));
  return (
    <>
      {services.map((service) => {
        const model = models.get(service.key);
        return (
          <ConnectionRow
            key={service.key}
            icon={<ServiceKindGlyph type={service.type} hop={service.hop} size={ICON_SIZE.sm} />}
            title={service.name}
            detail={model ? (service.hop ? model.what : model.technical) : fallbackDetail(service)}
            lines={serviceLines(model)}
            reason={model?.reason}
            badge={serviceBadge(model)}
            badgeLabel={model?.stateLabel ?? serviceStateLabel("running")}
            indent={service.hop}
            data-testid={`${testIdPrefix}-${service.key}`}
          />
        );
      })}
    </>
  );
}

/** The badge's colour for a running service's state, as Open connections picks it. */
export function serviceBadge(model: ServiceModel | undefined): BadgeVariant {
  switch (model?.state) {
    case undefined:
    case "running":
      return model?.kind === "tunnel" ? "connected" : "up";
    case "error":
      return "error";
    case "notReachable":
      return "notReachable";
    case "reconnecting":
      return "reconnecting";
    default:
      return "connecting";
  }
}

/** Where it runs and who is connected, while its model is not known yet. */
function fallbackDetail(service: WindowCloseService): string | undefined {
  const parts = [
    service.agent ? `agent ${service.agent}` : undefined,
    service.open > 0 ? `${countOf(service.open, "connection")} open` : undefined,
  ].filter((part): part is string => !!part);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}
