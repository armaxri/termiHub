import { Cable, Route, Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import { useAppStore, getActiveTab } from "@/store/appStore";
import { serialStatusChip, telnetStatusChip } from "@/utils/sessionStatusChips";
import { sshSecurityChip, type SshTrustLevel } from "@/utils/sshSecurityChip";
import { localShellChip } from "@/utils/localShellChip";
import { TabConnectionIcon } from "@/components/Terminal/TabConnectionIcon";
import {
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItem,
  MenuLabel,
  MenuSeparator,
} from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { useEffect } from "react";
import { refreshSerialLineState } from "@/services/serialLine";
import { useLiveBaudRate } from "@/services/serialBaudRate";
import { SerialBaudRateRows } from "@/components/Terminal/SerialBaudRateRows";
import { UnencryptedBadge } from "@/components/UnencryptedBadge";
import { useTabSshHostKeyTrust } from "@/store/sshHostKeyTrustBridge";
import { useSshAlgorithms } from "@/hooks/useSshAlgorithms";
import {
  forwardsSshAgent,
  requestSshAgentForwarding,
  useSshAgentForwarding,
} from "@/store/sshAgentForwardingStore";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { agentSetupTabOutcome } from "@/components/Terminal/AgentSetupTabStrip";
import { useProjectedSessionLifecycle } from "@/store/useSessionLifecycle";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { StatusBarName } from "./StatusBarLabel";
/** The chip icon per trust level: a check once the key is remembered. */
const TRUST_ICON: Record<SshTrustLevel, typeof ShieldCheck> = {
  trusted: ShieldCheck,
  once: ShieldAlert,
  pending: Shield,
};

/**
 * The SSH chip for the active tab (#5628): `SSH: user@host:port` on every SSH
 * tab, with ` via hop:port` when it jumps. A shield shows the host key's trust
 * and that the session is encrypted (#5839); clicking opens a popover with the
 * host, encryption, sign-in method and host key, plus a link to manage
 * trusted keys. Opening it asks for the negotiated cipher, MAC, key exchange
 * and host-key algorithm (#5896), which only the popover names. The tooltip (#5669) stays for hover. Hidden for non-SSH tabs,
 * and for an agent setup tab once its setup is over (#5980): its SSH session
 * ended with an outcome (#5992), and nothing in that tab reconnects it. A setup
 * whose link dropped without one keeps the greyed chip.
 */
export function SshStatus() {
  const config = useAppStore((s) => getActiveTab(s)?.config ?? undefined);
  const tabId = useAppStore((s) => getActiveTab(s)?.id);
  const sessionId = useAppStore((s) => getActiveTab(s)?.sessionId);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const hostKeys = useTabSshHostKeyTrust(tabId);
  const { algorithms, request: requestAlgorithms } = useSshAlgorithms(sessionId);
  const setupTab = useAgentSetupStatus((s) => (tabId ? s.tabs[tabId] : undefined));
  // The chip greys while the tab's session is down (#5955), so a dropped
  // session never reads as a live secure one — nor names the algorithms of
  // a transport that is gone (#5896).
  const lifecycle = useProjectedSessionLifecycle(tabId ?? "");
  const down = !!tabId && (lifecycle.exited || lifecycle.reconnecting);
  // Agent forwarding (#6966): asked once per session, for the tooltip line.
  const forwards = forwardsSshAgent(config);
  const agentForwarding = useSshAgentForwarding(forwards ? sessionId : null);
  useEffect(() => {
    if (forwards && sessionId) requestSshAgentForwarding(sessionId);
  }, [forwards, sessionId]);
  const chip = sshSecurityChip(config, hostKeys, down, down ? null : algorithms, agentForwarding);
  const setupOver = lifecycle.exited && agentSetupTabOutcome(setupTab, lifecycle.exitInfo) !== null;
  if (!chip || setupOver) return null;
  const TrustIcon = TRUST_ICON[chip.trust];
  return (
    <DropdownMenuRoot onOpenChange={(open) => open && !down && requestAlgorithms()}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={`status-bar__item status-bar__item--interactive status-bar__item--with-icon${
            chip.down ? " status-bar__item--down" : ""
          }`}
          data-testid="status-bar-ssh"
          data-trust={chip.trust}
          data-down={chip.down ? "true" : undefined}
          aria-label={chip.ariaLabel}
          title={chip.tooltip}
        >
          <Route size={ICON_SIZE.xs} aria-hidden />
          <StatusBarName text={`SSH: ${chip.label}`} className="status-bar__ssh-label" host />
          {/* Hovering the shield names what it means (#6421), not the whole chip. */}
          <span className="status-bar__ssh-trust-tip" title={chip.shield}>
            <TrustIcon
              size={ICON_SIZE.xs}
              aria-hidden
              className={`status-bar__ssh-trust status-bar__ssh-trust--${chip.trust}`}
              data-testid="status-bar-ssh-trust"
            />
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={4}
        width="wide"
        data-testid="status-bar-ssh-details"
      >
        <MenuLabel className="status-bar__ssh-title" data-testid="status-bar-ssh-details-title">
          {t("statusBar.ssh.title")}
        </MenuLabel>
        <dl className="status-bar__ssh-details">
          {chip.rows.map((row) => (
            <div key={row.id} className="status-bar__ssh-row">
              <dt>{row.label}</dt>
              <dd data-testid={`status-bar-ssh-details-${row.id}`} title={row.title}>
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
        <MenuSeparator />
        <MenuItem
          icon={<ShieldCheck size={ICON_SIZE.sm} aria-hidden />}
          onSelect={() => openSettingsTab({ category: "trusted-hosts" })}
          data-testid="status-bar-ssh-manage-trust"
        >
          {t("statusBar.ssh.manageTrust")}
        </MenuItem>
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

/**
 * The local-shell chip for the active tab (#5839): the shell's name, so the
 * bar is not empty in a local session. Hidden for remote and non-terminal tabs.
 */
export function LocalShellStatus() {
  const config = useAppStore((s) => getActiveTab(s)?.config ?? undefined);
  const contentType = useAppStore((s) => getActiveTab(s)?.contentType);
  const connectionId = useAppStore((s) => getActiveTab(s)?.connectionId);
  const chip = localShellChip(config, contentType);
  if (!chip || !config) return null;
  return (
    <span
      className="status-bar__item status-bar__item--with-icon"
      data-testid="status-bar-local-shell"
      title={chip.tooltip}
    >
      {/* The same glyph as the tab and sidebar (#6321): pwsh's, not `>_`. */}
      <TabConnectionIcon tab={{ config, connectionId }} size={ICON_SIZE.xs} />
      <StatusBarName text={chip.label} />
    </span>
  );
}

/**
 * The serial chip for the active tab (#5628): `<port> · 9600 8N1`, the key
 * facts for serial work. Hidden for non-serial tabs. While the port can switch
 * its rate in place (#6931) the chip is a button: its menu lists the rates,
 * a custom one, and saving a switched rate to the connection.
 */
export function SerialStatus() {
  const config = useAppStore((s) => getActiveTab(s)?.config ?? undefined);
  const tabId = useAppStore((s) => getActiveTab(s)?.id);
  const sessionId = useAppStore((s) => getActiveTab(s)?.sessionId ?? undefined);
  const liveRate = useLiveBaudRate(sessionId);
  // A direct or an agent-hosted serial session (#6945).
  const isSerial = serialStatusChip(config) !== null;
  useEffect(() => {
    if (isSerial && sessionId) void refreshSerialLineState(sessionId);
  }, [isSerial, sessionId]);
  const chip = serialStatusChip(config, liveRate);
  if (!chip) return null;
  const body = (
    <>
      <Cable size={ICON_SIZE.xs} aria-hidden />
      <StatusBarName text={chip.label} />
    </>
  );
  if (liveRate === undefined || !tabId || !sessionId) {
    return (
      <span className="status-bar__item" data-testid="status-bar-serial" title={chip.tooltip}>
        {body}
      </span>
    );
  }
  return (
    <DropdownMenuRoot onOpenChange={(open) => open && void refreshSerialLineState(sessionId)}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="status-bar__item status-bar__item--interactive status-bar__item--with-icon"
          data-testid="status-bar-serial"
          aria-label={tf("statusBar.serial.ariaLabel", { label: chip.label })}
          title={chip.tooltip}
        >
          {body}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={4}
        data-testid="status-bar-serial-menu"
      >
        <MenuLabel>{t("serialLine.baudRate")}</MenuLabel>
        <SerialBaudRateRows
          tab={{ id: tabId, sessionId }}
          liveRate={liveRate}
          testIdPrefix="status-bar-serial"
        />
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

/**
 * The telnet chip for the active tab (#5749): `Telnet: host:port` with the
 * "Unencrypted" badge, since telnet sends everything in clear text. Hidden for
 * non-telnet tabs.
 */
export function TelnetStatus() {
  const config = useAppStore((s) => getActiveTab(s)?.config ?? undefined);
  const connectionId = useAppStore((s) => getActiveTab(s)?.connectionId);
  const chip = telnetStatusChip(config);
  if (!chip || !config) return null;
  return (
    <span
      className="status-bar__item status-bar__item--with-icon"
      data-testid="status-bar-telnet"
      title={chip.tooltip}
    >
      {/* The same glyph as the tab and sidebar (telnet-1, #7524), not `>_`. */}
      <TabConnectionIcon tab={{ config, connectionId }} size={ICON_SIZE.xs} />
      <StatusBarName text={chip.label} host />
      <UnencryptedBadge data-testid="status-bar-telnet-unencrypted" />
    </span>
  );
}
