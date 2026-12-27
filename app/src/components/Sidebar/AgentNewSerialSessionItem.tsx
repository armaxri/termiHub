import { useMemo, useState } from "react";
import { Cable } from "lucide-react";
import { MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@/components/ui";
import { listAgentSerialPorts } from "@/services/api";
import { useSerialPortRescan } from "@/components/DynamicForm/useSerialPortRescan";
import { useAppStore } from "@/store/appStore";
import { serialDeviceName, sortSerialPorts } from "@/utils/serialPorts";
import { t, tf } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";

interface AgentNewSerialSessionItemProps {
  agentId: string;
  /** The agent's name, for the reason the item is off. */
  agentName: string;
  /** The agent's connect-time `availableSerialPorts` snapshot. */
  snapshot: readonly string[];
  /** Whether the agent advertises `serialPortRescan` (`serial.list_ports`). */
  canRescan: boolean;
  /** Open a serial session on `port`. */
  onSelectPort: (port: string) => void;
}

/** Raised by the agent lister when the agent cannot list its ports on demand. */
class AgentRescanUnsupported extends Error {}

/** The agent's serial connection type, as its registry names it. */
const SERIAL_TYPE = "serial";

/**
 * The agent context menu's "New serial session ▸" (#5075, #9469): one row per
 * port the agent reports, each opening a session on it, then Other…, which
 * opens the agent's New connection editor on the Serial type with the first
 * port filled in, where the baud rate and the other line settings are set
 * (the same serial form a local serial connection uses).
 *
 * It is mounted only while the menu is open, so for an agent advertising
 * `serialPortRescan` the ports are enumerated freshly on open and rescanned
 * (with the editor's backoff, #5069) while the menu stays open: an adapter
 * plugged in after connect is offered, an unplugged one is not. The
 * connect-time snapshot stands in until the first scan answers, and is kept
 * for older agents (or one that answers "unsupported"). With no port to offer
 * the item stays, off, and says why: a rescanning agent's list refreshes, an
 * older agent's does not.
 */
export function AgentNewSerialSessionItem({
  agentId,
  agentName,
  snapshot,
  canRescan,
  onSelectPort,
}: AgentNewSerialSessionItemProps) {
  const [unsupported, setUnsupported] = useState(false);
  const agentRescan = canRescan && !unsupported;
  const lister = useMemo(
    () => async () => {
      const result = await listAgentSerialPorts(agentId);
      if (!result.supported) {
        setUnsupported(true);
        throw new AgentRescanUnsupported(agentId);
      }
      return result.details ?? result.ports;
    },
    [agentId]
  );
  const detected = useSerialPortRescan({ enabled: agentRescan, lister });
  const sortedSnapshot = useMemo(() => sortSerialPorts(snapshot), [snapshot]);
  const scanned = agentRescan && detected.scanned;
  const ports = scanned ? detected.ports : sortedSnapshot;

  const openOther = () => {
    const port = ports[0];
    useAppStore.getState().openAgentDefinitionEditorTab(agentId, "new", null, undefined, {
      type: SERIAL_TYPE,
      config: port === undefined ? {} : { port },
    });
  };

  const icon = <Cable size={ICON_SIZE.sm} />;
  if (ports.length === 0) {
    const reason = tf(agentRescan ? "agent.serial.none" : "agent.serial.noneOldAgent", {
      agent: agentName,
    });
    return (
      <MenuSub>
        <MenuSubTrigger icon={icon} disabledReason={reason} data-testid="context-agent-new-serial">
          {t("agent.serial.new")}
        </MenuSubTrigger>
      </MenuSub>
    );
  }

  return (
    <MenuSub>
      <MenuSubTrigger icon={icon} data-testid="context-agent-new-serial">
        {t("agent.serial.new")}
      </MenuSubTrigger>
      <MenuSubContent data-testid="context-agent-new-serial-submenu">
        {ports.map((port) => {
          const device = scanned ? detected.devices.get(port) : undefined;
          return (
            <MenuItem
              key={port}
              description={device ? serialDeviceName(device) : undefined}
              onSelect={() => onSelectPort(port)}
              data-testid="context-agent-new-serial-port"
              data-port={port}
            >
              {port}
            </MenuItem>
          );
        })}
        <MenuSeparator />
        <MenuItem
          description={t("agent.serial.otherDescription")}
          onSelect={openOther}
          data-testid="context-agent-new-serial-other"
        >
          {t("agent.serial.other")}
        </MenuItem>
      </MenuSubContent>
    </MenuSub>
  );
}
