import { t, tf } from "@/i18n/catalog";
import {
  PROTOCOL_LABELS,
  type EmbeddedServerConfig,
  type ServerStats,
} from "@/types/embeddedServer";
import { localhostIn, serviceTrafficLine } from "@/utils/serviceTraffic";
import { tftpPortNote } from "@/components/ServiceEditor/PortNote";
import { shareTypeHelp } from "@/utils/shareTypeHelp";
import { fileServerStartMode } from "@/utils/serviceModel";

/** The URL a server listens on, e.g. `http://127.0.0.1:8080`. */
export function serverUrl(config: EmbeddedServerConfig): string {
  return `${config.serverType}://${config.bindHost}:${config.port}`;
}

/**
 * The service row's tooltip lines (#5770): the protocol and address it
 * listens on, what it is for, the folder it serves, read-only, where it runs, how
 * it starts (#6776) and —
 * while it runs — its traffic. The row itself shows only the name, the
 * description and markers that need attention. See docs/copy-style.md ->
 * "List rows".
 */
export function serverRowTooltip(
  config: EmbeddedServerConfig,
  opts: { stats?: ServerStats; runsOn?: string; onAgent?: boolean } = {}
): string[] {
  const out = [
    tf("server.tooltip.listen", {
      protocol: PROTOCOL_LABELS[config.serverType],
      url: localhostIn(serverUrl(config)),
    }),
    shareTypeHelp(config.serverType).lines[0],
    tf("server.tooltip.root", { path: config.rootDirectory }),
  ];
  if (config.readOnly) out.push(t("server.tooltip.readOnly"));
  // Devices ask on 69 (V-003).
  if (config.serverType === "tftp") out.push(tftpPortNote(config.port, opts.onAgent ?? false));
  if (opts.runsOn) out.push(opts.runsOn);
  // How it starts (#6776).
  out.push(fileServerStartMode(config).line);
  if (opts.stats) {
    out.push(serviceTrafficLine(opts.stats));
  }
  return out;
}
