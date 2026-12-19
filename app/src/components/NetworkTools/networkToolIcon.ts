import { EthernetPort, HeartPulse, Power, Radar, Route, ScanLine, Signpost } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import type { LucideIcon } from "lucide-react";
import type { NetworkTool } from "@/types/terminal";

/**
 * The icon of each network tool (#6479), shared by its tab and its sidebar
 * quick action so a tool reads the same in both places — and a tool tab never
 * falls back to the terminal's `>_` connection icon.
 */
export const NETWORK_TOOL_ICON: Record<NetworkTool, LucideIcon> = {
  ping: MEANING_ICONS.ping,
  "ping-sweep": Radar,
  "port-scanner": ScanLine,
  "dns-lookup": Signpost,
  traceroute: Route,
  "http-monitor": HeartPulse,
  wol: Power,
  "open-ports": EthernetPort,
};

/** The icon of a network tool; the Network tools view's own icon when unknown. */
export function networkToolIcon(tool: NetworkTool | undefined): LucideIcon {
  return (tool && NETWORK_TOOL_ICON[tool]) || MEANING_ICONS.networkTools;
}
