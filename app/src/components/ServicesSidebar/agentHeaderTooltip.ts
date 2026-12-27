import { wordMark } from "@/components/Sidebar/wordMark";
import { t, tf } from "@/i18n/catalog";
import type { ServiceKind, ServiceModel } from "@/utils/serviceModel";
import { rowTooltip } from "@/utils/rowTooltip";

/** "4 tunnels and 1 file server". */
function servicesText(models: readonly ServiceModel[]): string {
  const count = (kind: ServiceKind) => models.filter((model) => model.kind === kind).length;
  const tunnels = count("tunnel");
  const servers = count("fileServer");
  const tunnelsText =
    tunnels === 1
      ? t("service.agent.tunnel")
      : tf("service.agent.tunnels", { count: String(tunnels) });
  const serversText =
    servers === 1
      ? t("service.agent.server")
      : tf("service.agent.servers", { count: String(servers) });
  if (servers === 0) return tunnelsText;
  if (tunnels === 0) return serversText;
  return tf("service.agent.both", { tunnels: tunnelsText, servers: serversText });
}

/**
 * The short line under an offline agent's name (#6888): what its services do
 * while it is offline, said once. Waiting rows say "Waiting for agent" on their
 * own; only when every one waits is that the line.
 */
function agentNote(own: readonly ServiceModel[], pending: boolean): string {
  if (pending) return t("service.agent.note.stopping");
  if (own.every((model) => model.state === "waiting")) return t("service.agent.note.waiting");
  return t("service.agent.note.unknown");
}

/** The tooltip of an offline agent's line: which of its services do what (#6888). */
function agentTooltip(own: readonly ServiceModel[], pending: boolean): string[] {
  if (pending) return [tf("service.agent.tip.stopping", { services: servicesText(own) })];
  const waiting = own.filter((model) => model.state === "waiting");
  const others = own.filter((model) => model.state !== "waiting");
  return [
    ...(waiting.length > 0
      ? [tf("service.agent.tip.waiting", { services: servicesText(waiting) })]
      : []),
    ...(others.length > 0
      ? [tf("service.agent.tip.unknown", { services: servicesText(others) })]
      : []),
  ];
}

/**
 * The offline agent line's tooltip under its name (#6888, #8199), the shared
 * recipe: what its "Offline" mark says, then what its services do while it is
 * gone and which of them do what.
 */
export function agentHeaderTooltip(own: readonly ServiceModel[], pending: boolean): string[] {
  return rowTooltip({
    state: wordMark("treeRow.mark.offline", agentCount(own.length)).text,
    facts: [agentNote(own, pending), ...agentTooltip(own, pending)],
  });
}

/** "1 service", "5 services". */
export function agentCount(count: number): string {
  return count === 1
    ? t("service.agent.count.one")
    : tf("service.agent.count", { count: String(count) });
}
