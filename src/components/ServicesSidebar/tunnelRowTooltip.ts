import { t, tf } from "@/i18n/catalog";
import { THIS_COMPUTER, type TunnelConfig, type TunnelStats } from "@/types/tunnel";
import { isPrivateBind } from "@/utils/serviceAddress";
import { localhostIn, serviceTrafficLine } from "@/utils/serviceTraffic";
import { serviceStartMode } from "@/utils/serviceModel";
import { UNREADABLE_HOST } from "@/utils/hostChoice";
import { tunnelPortMapping } from "@/utils/tunnelSummary";
import { tunnelTypeHelp } from "@/utils/tunnelTypeHelp";

/** What the tunnel row's tooltip needs beyond the config (#5770). */
export interface TunnelRowTooltipInput {
  /** The SSH connection's name ("Unknown" when it is gone). */
  sshLabel: string;
  /** The host badge: the agent's name, "this computer" or an unknown machine. */
  host: { label: string; onAgent: boolean; unreadable?: boolean };
  /** Live counters, shown only while the tunnel is active. */
  stats?: TunnelStats;
  /** Smoothed upload / download rates in bytes per second. */
  upRate?: number | null;
  downRate?: number | null;
  /** A reachability note that does not need attention ("reachable on …"). */
  reach?: string | null;
  /** The bound address the agent reported. */
  boundAddress?: string;
}

/**
 * The tunnel row's tooltip lines (#5770): the forwarding (type and ports), what
 * that type does (#6027), the SSH connection it goes through, the machine that hosts it, how it
 * starts (#6776), and — while it
 * runs — its traffic. The row itself shows only the name, the description and
 * markers that need attention. See docs/copy-style.md -> "List rows".
 */
export function tunnelRowTooltip(tunnel: TunnelConfig, input: TunnelRowTooltipInput): string[] {
  const help = tunnelTypeHelp(
    tunnel.tunnelType.type,
    input.host.unreadable
      ? UNREADABLE_HOST
      : input.host.onAgent
        ? { kind: "agent", agentId: input.host.label }
        : THIS_COMPUTER
  );
  const out = [
    tf("tunnel.tooltip.forward", {
      type: help.label,
      flag: help.flag,
      mapping: localhostIn(tunnelPortMapping(tunnel)),
    }),
    help.lines[0],
    tf("tunnel.tooltip.via", { connection: input.sshLabel }),
    input.host.unreadable
      ? t("service.host.unreadable")
      : input.host.onAgent
        ? tf("tunnel.tooltip.hostAgent", { agent: input.host.label })
        : t("tunnel.tooltip.hostLocal"),
    // How it starts (#6776).
    serviceStartMode(tunnel.autoStart, tunnel.startWithConnection ? input.sshLabel : undefined)
      .line,
  ];
  // What a browser needs to use a proxy (V-005).
  if (tunnel.tunnelType.type === "dynamic" && !input.host.onAgent) {
    const { localHost, localPort } = tunnel.tunnelType.config;
    const host = isPrivateBind(localHost) ? "localhost" : localHost.trim();
    out.push(tf("tunnel.tooltip.socks", { host, port: String(localPort) }));
  }
  if (input.stats) {
    out.push(serviceTrafficLine(input.stats, input.upRate, input.downRate));
  }
  if (input.reach) {
    out.push(
      input.boundAddress
        ? tf("tunnel.tooltip.bound", {
            address: localhostIn(input.boundAddress),
            reach: input.reach,
          })
        : input.reach
    );
  }
  return out;
}
