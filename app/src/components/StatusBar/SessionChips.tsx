import { Cable, Route, Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import { useAppStore, getActiveTab } from "@/store/appStore";
import { serialStatusChip, telnetStatusChip } from "@/utils/sessionStatusChips";
import { sshSecurityChip, type SshTrustLevel } from "@/utils/sshSecurityChip";
import { localShellChip } from "@/utils/localShellChip";
import { dockerChip } from "@/utils/dockerChip";
import { connectionConfigFields } from "@/utils/connectionConfigFields";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { TabConnectionIcon } from "@/components/Terminal/TabConnectionIcon";
import { DetailsList, DetailsRow, MenuItem, MenuLabel, MenuSeparator } from "@/components/ui";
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
import { StatusBarMenu } from "./StatusBarMenu";
import { StatusBarTip } from "./StatusBarTip";
import { useActiveSessionChipState } from "./useSessionChipState";
import { sessionChipDownClass, withSessionChipState } from "@/utils/sessionChipState";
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
 * whose link dropped without one keeps the greyed chip. While the session is
 * not live the chip greys and appends its tab mark's word (#9387), as every
 * session chip does.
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
  // a transport that is gone (#5896) — and says the state in words (#9387).
  const lifecycle = useProjectedSessionLifecycle(tabId ?? "");
  const state = useActiveSessionChipState();
  const down = !!tabId && state !== undefined;
  // Agent forwarding (#6966): asked once per session, for the tooltip line.
  const forwards = forwardsSshAgent(config);
  const agentForwarding = useSshAgentForwarding(forwards ? sessionId : null);
  useEffect(() => {
    if (forwards && sessionId) requestSshAgentForwarding(sessionId);
  }, [forwards, sessionId]);
  const chip = sshSecurityChip(
    config,
    hostKeys,
    down ? (state ?? true) : false,
    down ? null : algorithms,
    agentForwarding
  );
  const setupOver = lifecycle.exited && agentSetupTabOutcome(setupTab, lifecycle.exitInfo) !== null;
  if (!chip || setupOver) return null;
  const TrustIcon = TRUST_ICON[chip.trust];
  return (
    <StatusBarMenu
      label={chip.ariaLabel}
      tooltip={chip.tooltip}
      testId="status-bar-ssh"
      className={`status-bar__item--with-icon${sessionChipDownClass(chip.down)}`}
      triggerAttributes={{ "data-trust": chip.trust, "data-down": chip.down ? "true" : undefined }}
      onOpenChange={(open) => open && !down && requestAlgorithms()}
      width="wide"
      menuTestId="status-bar-ssh-details"
      value={
        <>
          <Route size={ICON_SIZE.xs} aria-hidden />
          <StatusBarName
            text={withSessionChipState({ label: `SSH: ${chip.label}`, tooltip: "" }, state).label}
            className="status-bar__ssh-label"
            host
          />
          {/* The chip's tooltip ends with what the shield means (#6421, #8716). */}
          <span className="status-bar__ssh-trust-tip">
            <TrustIcon
              size={ICON_SIZE.xs}
              aria-hidden
              className={`status-bar__ssh-trust status-bar__ssh-trust--${chip.trust}`}
              data-testid="status-bar-ssh-trust"
            />
          </span>
        </>
      }
    >
      <MenuLabel className="status-bar__ssh-title" data-testid="status-bar-ssh-details-title">
        {t("statusBar.ssh.title")}
      </MenuLabel>
      <DetailsList density="compact" className="status-bar__ssh-details">
        {chip.rows.map((row) => (
          <DetailsRow
            key={row.id}
            label={row.label}
            data-testid={`status-bar-ssh-details-${row.id}`}
            wrapValue={(value) => <StatusBarTip content={row.title}>{value}</StatusBarTip>}
          >
            {row.value}
          </DetailsRow>
        ))}
      </DetailsList>
      <MenuSeparator />
      <MenuItem
        icon={<ShieldCheck size={ICON_SIZE.sm} aria-hidden />}
        onSelect={() => openSettingsTab({ category: "trusted-hosts" })}
        data-testid="status-bar-ssh-manage-trust"
      >
        {t("statusBar.ssh.manageTrust")}
      </MenuItem>
    </StatusBarMenu>
  );
}

/**
 * The local-shell chip for the active tab (#5839): the shell's name, so the
 * bar is not empty in a local session. Hidden for remote and non-terminal tabs.
 * Once the process exited or the session is otherwise down, it greys and says
 * so (#9387).
 */
export function LocalShellStatus() {
  const config = useAppStore((s) => getActiveTab(s)?.config ?? undefined);
  const contentType = useAppStore((s) => getActiveTab(s)?.contentType);
  const connectionId = useAppStore((s) => getActiveTab(s)?.connectionId);
  const state = useActiveSessionChipState();
  const base = localShellChip(config, contentType);
  if (!base || !config) return null;
  const chip = withSessionChipState(base, state);
  return (
    <StatusBarTip content={chip.tooltip}>
      <span
        className={`status-bar__item status-bar__item--with-icon${sessionChipDownClass(chip.down)}`}
        data-testid="status-bar-local-shell"
        data-down={chip.down ? "true" : undefined}
      >
        {/* The same glyph as the tab and sidebar (#6321): pwsh's, not `>_`. */}
        <TabConnectionIcon tab={{ config, connectionId }} size={ICON_SIZE.xs} />
        <StatusBarName text={chip.label} />
      </span>
    </StatusBarTip>
  );
}

/**
 * The Docker/Podman chip for the active tab (#10267): the runtime and the
 * container, Compose service or image, as the connect card names them (#8755).
 * Built like the local-shell chip: the tab's glyph, the facts, and the shared
 * state word while the session is down (#9387). Hidden for other tabs.
 */
export function DockerStatus() {
  const config = useAppStore((s) => getActiveTab(s)?.config ?? undefined);
  const contentType = useAppStore((s) => getActiveTab(s)?.contentType);
  const connectionId = useAppStore((s) => getActiveTab(s)?.connectionId);
  const { remoteAgents } = useProjectedAgents();
  const state = useActiveSessionChipState();
  const agentId = connectionConfigFields(config).agentId;
  const agentName = remoteAgents.find((a) => a.id === agentId)?.name;
  const base = dockerChip(config, contentType, agentName);
  if (!base || !config) return null;
  const chip = withSessionChipState(base, state);
  return (
    <StatusBarTip content={chip.tooltip}>
      <span
        className={`status-bar__item status-bar__item--with-icon${sessionChipDownClass(chip.down)}`}
        data-testid="status-bar-docker"
        data-down={chip.down ? "true" : undefined}
      >
        {/* The same glyph as the tab and sidebar. */}
        <TabConnectionIcon tab={{ config, connectionId }} size={ICON_SIZE.xs} />
        <StatusBarName text={chip.label} />
      </span>
    </StatusBarTip>
  );
}

/**
 * The serial chip for the active tab (#5628): `<port> · 9600 8N1`, the key
 * facts for serial work. Hidden for non-serial tabs. While the port can switch
 * its rate in place (#6931) the chip is a button: its menu lists the rates,
 * a custom one, and saving a switched rate to the connection. While the
 * session is down (its device unplugged, #9387) the chip greys, says so, and
 * offers no rate menu: there is no port to switch.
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
  const state = useActiveSessionChipState();
  const base = serialStatusChip(config, liveRate);
  if (!base) return null;
  const chip = withSessionChipState(base, state);
  const body = (
    <>
      <Cable size={ICON_SIZE.xs} aria-hidden />
      <StatusBarName text={chip.label} />
    </>
  );
  if (chip.down || liveRate === undefined || !tabId || !sessionId) {
    return (
      <StatusBarTip content={chip.tooltip}>
        <span
          className={`status-bar__item${sessionChipDownClass(chip.down)}`}
          data-testid="status-bar-serial"
          data-down={chip.down ? "true" : undefined}
        >
          {body}
        </span>
      </StatusBarTip>
    );
  }
  return (
    <StatusBarMenu
      value={body}
      label={tf("statusBar.serial.ariaLabel", { label: chip.label })}
      tooltip={chip.tooltip}
      testId="status-bar-serial"
      className="status-bar__item--with-icon"
      onOpenChange={(open) => open && void refreshSerialLineState(sessionId)}
      menuTestId="status-bar-serial-menu"
    >
      <MenuLabel>{t("serialLine.baudRate")}</MenuLabel>
      <SerialBaudRateRows
        tab={{ id: tabId, sessionId }}
        liveRate={liveRate}
        testIdPrefix="status-bar-serial"
      />
    </StatusBarMenu>
  );
}

/**
 * The telnet chip for the active tab (#5749): `Telnet: host:port` with the
 * "Unencrypted" badge, since telnet sends everything in clear text. Hidden for
 * non-telnet tabs. While the session is down it greys and says so (#9387).
 */
export function TelnetStatus() {
  const config = useAppStore((s) => getActiveTab(s)?.config ?? undefined);
  const connectionId = useAppStore((s) => getActiveTab(s)?.connectionId);
  const state = useActiveSessionChipState();
  const base = telnetStatusChip(config);
  if (!base || !config) return null;
  const chip = withSessionChipState(base, state);
  return (
    <StatusBarTip content={chip.tooltip}>
      <span
        className={`status-bar__item status-bar__item--with-icon${sessionChipDownClass(chip.down)}`}
        data-testid="status-bar-telnet"
        data-down={chip.down ? "true" : undefined}
      >
        {/* The same glyph as the tab and sidebar (telnet-1, #7524), not `>_`. */}
        <TabConnectionIcon tab={{ config, connectionId }} size={ICON_SIZE.xs} />
        <StatusBarName text={chip.label} host />
        <UnencryptedBadge data-testid="status-bar-telnet-unencrypted" />
      </span>
    </StatusBarTip>
  );
}
