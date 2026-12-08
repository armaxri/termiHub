import { useMemo, useRef, useState } from "react";
import { Cable } from "lucide-react";
import { Button, Checkbox } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useSerialPortRescan } from "@/components/DynamicForm/useSerialPortRescan";
import {
  lastSeenSerialDevice,
  rankSerialPortsFor,
  serialDeviceName,
  type SerialPortDevice,
} from "@/utils/serialPorts";
import {
  agentSerialPortLister,
  connectTabOnSerialPort,
  saveSerialPortToAgentDefinition,
  saveSerialPortToConnection,
  serialAgentDefinitionOfTab,
} from "@/services/serialPortPick";
import { t, tf } from "@/i18n/catalog";
import "./SerialPortQuickPicks.css";

/** Props for {@link SerialPortQuickPicks}. */
export interface SerialPortQuickPicksProps {
  /** The tab whose configured port is missing. */
  tabId: string;
  /** The configured port that was not found. */
  configuredPort: string;
  /** The tab's saved connection, when it has one: enables "Save to connection". */
  connectionId?: string;
  /**
   * The agent hosting the serial session (#6956): its host's ports are
   * listed, and "Save to connection" writes the agent definition the tab was
   * opened from. Omitted for a direct serial tab.
   */
  agentId?: string;
}

/**
 * The ports detected now, as one-click "Use COM5" actions for a "Serial port
 * not found" screen (#6932). The list rescans while it is shown, so a device
 * plugged in now appears. A port with the missing port's last known USB
 * identity comes first, marked "Same device". The chosen port is used for this
 * session; ticking "Save the chosen port to the connection" also saves it.
 */
export function SerialPortQuickPicks({
  tabId,
  configuredPort,
  connectionId,
  agentId,
}: SerialPortQuickPicksProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const [save, setSave] = useState(false);
  const lister = useMemo(
    () => (agentId === undefined ? undefined : agentSerialPortLister(agentId)),
    [agentId]
  );
  const detected = useSerialPortRescan({
    enabled: true,
    lister,
    targetRef: listRef,
    host: agentId,
  });
  // An agent-hosted tab saves to the agent definition it was opened from.
  const agentDefinition = useMemo(
    () => (agentId === undefined ? undefined : serialAgentDefinitionOfTab(tabId)),
    [agentId, tabId]
  );
  const canSave = agentId === undefined ? connectionId !== undefined : !!agentDefinition;
  const ranked = useMemo(() => {
    const ports: SerialPortDevice[] = detected.ports
      .filter((p) => p !== configuredPort)
      .map((p) => detected.devices.get(p) ?? { path: p });
    return rankSerialPortsFor(ports, lastSeenSerialDevice(configuredPort, agentId));
  }, [detected.ports, detected.devices, configuredPort, agentId]);

  const handleUse = (port: string) => {
    if (save && agentDefinition) void saveSerialPortToAgentDefinition(agentDefinition, port);
    else if (save && connectionId && agentId === undefined) {
      void saveSerialPortToConnection(connectionId, port);
    }
    connectTabOnSerialPort(tabId, port);
  };

  return (
    <div className="serial-port-picks" ref={listRef} data-testid="serial-port-picks">
      <p className="serial-port-picks__heading">{t("serialPort.pick.heading")}</p>
      {detected.loaded && ranked.length === 0 && (
        <p className="serial-port-picks__empty" role="status" data-testid="serial-port-picks-none">
          {t("serialPort.found.none")}
        </p>
      )}
      {ranked.length > 0 && (
        <ul className="serial-port-picks__list">
          {ranked.map(({ port, sameDevice }) => {
            const name = serialDeviceName(port);
            return (
              <li
                key={port.path}
                className="serial-port-picks__row"
                data-testid={`serial-port-pick-${port.path}`}
              >
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Cable size={ICON_SIZE.sm} />}
                  onClick={() => handleUse(port.path)}
                  data-testid={`serial-port-pick-use-${port.path}`}
                >
                  {tf("serialPort.pick.use", { port: port.path })}
                </Button>
                {name && <span className="serial-port-picks__name">{name}</span>}
                {sameDevice && (
                  <span className="serial-port-picks__same">{t("serialPort.pick.sameDevice")}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canSave && ranked.length > 0 && (
        <label className="serial-port-picks__save">
          <Checkbox checked={save} onCheckedChange={setSave} data-testid="serial-port-picks-save" />
          {t("serialPort.pick.save")}
        </label>
      )}
    </div>
  );
}
