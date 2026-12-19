import { tf } from "@/i18n/catalog";
import { PROTOCOL_LABELS, type EmbeddedServerConfig } from "@/types/embeddedServer";
import { localhostIn } from "@/utils/serviceTraffic";
import type { ServiceKindTooltip } from "@/components/ServiceListItem/serviceRowTooltip";

/** The URL a server listens on, e.g. `http://127.0.0.1:8080`. */
export function serverUrl(config: EmbeddedServerConfig): string {
  return `${config.serverType}://${config.bindHost}:${config.port}`;
}

/**
 * What only a file server adds to the shared service-row tooltip (#5770,
 * #8199): its protocol and the URL it listens on, and the folder it serves.
 * What it is for (download only or not), its state, where it runs and who
 * reaches it are the shared row's lines; the TFTP port note, how it starts and
 * the traffic are on its editor and its Activity view.
 */
export function serverRowTooltip(config: EmbeddedServerConfig): ServiceKindTooltip {
  return {
    type: PROTOCOL_LABELS[config.serverType],
    listen: localhostIn(serverUrl(config)),
    facts: [tf("server.tooltip.root", { path: config.rootDirectory })],
  };
}
