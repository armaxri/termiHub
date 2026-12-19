import { THIS_COMPUTER, type TunnelConfig } from "@/types/tunnel";
import { localhostIn } from "@/utils/serviceTraffic";
import { tunnelPortMapping } from "@/utils/tunnelSummary";
import { tunnelTypeHelp } from "@/utils/tunnelTypeHelp";
import type { ServiceKindTooltip } from "@/components/ServiceListItem/serviceRowTooltip";

/**
 * What only a tunnel adds to the shared service-row tooltip (#5770, #8199):
 * its type with the `ssh` flag and where it forwards, e.g. `Local (ssh -L)`
 * from `localhost:15432` to `db:5432`. What it is for, its state, the SSH
 * server, where it runs and who reaches it are the shared row's lines; what
 * the type does, how it starts and the traffic are on its editor and its
 * Activity view.
 */
export function tunnelRowTooltip(tunnel: TunnelConfig): ServiceKindTooltip {
  const { label, flag } = tunnelTypeHelp(tunnel.tunnelType.type, THIS_COMPUTER);
  const [listen, to] = localhostIn(tunnelPortMapping(tunnel)).split(" → ");
  return { type: `${label} (${flag})`, listen, to };
}
