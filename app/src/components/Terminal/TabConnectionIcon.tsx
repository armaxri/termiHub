import type { TerminalTab } from "@/types/terminal";
import { ConnectionIcon } from "@/utils/connectionIcons";
import { useSavedConnection } from "@/hooks/useSavedConnection";
import { useAgentDefinition } from "@/hooks/useAgentDefinition";
import { readConfigString } from "@/utils/connectionConfigFields";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface TabConnectionIconProps {
  tab: Pick<TerminalTab, "config" | "connectionId"> & Partial<Pick<TerminalTab, "agentErrorMeta">>;
  size?: number;
  className?: string;
}

/**
 * The connection icon for a terminal tab. When the tab was opened from a saved
 * connection (#5008) or an agent connection definition (#5021), its custom
 * icon, icon colour and emoji are looked up live, so an edit in the connection
 * editor shows on open tabs immediately; otherwise the type icon is drawn.
 */
export function TabConnectionIcon({ tab, size = ICON_SIZE.sm, className }: TabConnectionIconProps) {
  const saved = useSavedConnection(tab.connectionId);
  const isAgentSession = tab.config.type === "remote-session";
  // An unavailable agent's placeholder (#9386) names its definition in its meta.
  const placeholder = tab.agentErrorMeta?.deletedConnection ? undefined : tab.agentErrorMeta;
  const agentDef = useAgentDefinition(
    placeholder?.agentId ?? (isAgentSession ? readConfigString(tab.config, "agentId") : undefined),
    placeholder?.definitionId ??
      (isAgentSession ? readConfigString(tab.config, "definitionId") : undefined)
  );
  const source = saved ?? agentDef;
  return (
    <ConnectionIcon
      config={
        agentDef && placeholder
          ? { type: "remote-session", config: { sessionType: agentDef.sessionType } }
          : tab.config
      }
      customIcon={source?.icon}
      iconColor={source?.iconColor}
      iconEmoji={source?.iconEmoji}
      size={size}
      className={className}
    />
  );
}
