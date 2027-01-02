import { useCallback, useEffect, useMemo, useRef } from "react";
import { ArrowRightLeft, Pencil, KeyRound, Settings, Play } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button } from "@/components/ui/Button";
import {
  ConnectProgress,
  type ConnectProgressPhase,
  type ConnectStage,
} from "@/components/ui/ConnectProgress";
import { useTabConnectProgress } from "@/store/connectProgressBridge";
import { ABORTED_CONNECT_MESSAGE } from "@/store/reconnectHelpers";
import { connectDeadlineFiresAt } from "@/store/slices/terminalSessionStateSlice";
import {
  buildStages,
  connectTypeLabel,
  showsRestingStepper,
  stepsFor,
  type StepId,
} from "@/utils/connectStages";
import {
  connectTimeoutMessage,
  connectTimeoutMs,
  CONNECTING_TIMEOUT_MS,
} from "@/utils/connectTimeout";
import { ConnectTypeIcon } from "./ConnectTypeIcon";
import { useAppStore } from "@/store/appStore";
import { useProjectedSessionLifecycle } from "@/store/useSessionLifecycle";
import { useElapsed } from "@/hooks/useElapsed";
import { getPlatform } from "@/utils/platform";
import {
  backendFamilyFromSessionType,
  connectionErrorHeading,
  connectionErrorHint,
  isHintLedErrorKind,
  isSecretRejectionKind,
  isSelfExplainingErrorKind,
  serialPortInTabCopy,
  shellFixInSettings,
  startsAShell,
} from "@/utils/connectionErrorHints";
import { t } from "@/i18n/catalog";
import { formatElapsed } from "@/utils/formatters";
import { useCredentialReentry, useCredentialReentryTarget } from "./CredentialReentry";
import {
  ConnectErrorDetails,
  ConnectFailureActions,
  ConnectFailureHint,
  restingConnectHeading,
} from "./ConnectFailure";
import { RefusedHostKeyFacts } from "./RefusedHostKeyFacts";
import { CopyPublicKeyAction } from "./CopyPublicKeyAction";
import { SerialPortQuickPicks } from "./SerialPortQuickPicks";
import { useSerialPortHolder, useSwitchToHolderTab } from "./useSerialPortHolder";
import { NetworkStepButton } from "./NetworkStepButton";
import { markTerminalRefocusPending } from "./terminalRefocus";
import { DEFAULT_SHELL_ANCHOR } from "@/components/Settings/settingsAnchors";
import { MAX_AGENT_SPAWN_ATTEMPTS } from "./terminalConnectionPlan";
import { reconnectAttemptLabel, reconnectingHeading } from "@/utils/reconnectStatus";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./TerminalConnectionOverlay.css";
import {
  connectStageHeading,
  connectionStateHeading,
  connectionVerb,
} from "@/utils/connectionStateCopy";
import { clock } from "@/utils/clock";
import { terminalConnectPhase } from "@/utils/tabStatus";
import {
  editActionLabel,
  editSessionAsConnection,
  focusRequestForFailure,
  focusRequestForHopFailure,
  jumpHostConnectFailure,
  terminalFailureSteps,
} from "@/utils/connectFailureActions";
import type { JumpHostConfig } from "@/types/connection";
import { slowConnectHint } from "@/utils/slowConnectHint";

interface TerminalConnectionOverlayProps {
  tabId: string;
  /** Required by closeTab. Available from the panel loop in SplitView. */
  panelId: string;
  tabTitle: string;
  isVisible: boolean;
  /**
   * The effective connection type, e.g. "ssh", "telnet", "serial", "local".
   * For remote-session tabs this should be the inner sessionType.
   * Used, with the typed failure kind, to select contextual error hints.
   */
  sessionType?: string;
  /** The session runs on a remote agent (a `remote-session` tab). */
  viaAgent?: boolean;
  /** The agent an agent session runs on (#6878). */
  agentId?: string;
  /** Host / port path from the tab's config; falls back to the tab title. */
  target?: string;
  /** Detail chips (port, jump host, baud rate). */
  details?: string[];
  /**
   * The tab's jump-host chain: names the hop a connect failed at when the tab
   * has no saved connection to read it from (#8925).
   */
  jumpHosts?: readonly JumpHostConfig[];
  /**
   * Id of the saved connection the tab was opened from, when known. Enables
   * the failure screen's **Edit connection** action (#5183).
   */
  connectionId?: string;
  /** The SSH key path, named in an unusable key's re-encrypt command (#6589). */
  keyPath?: string;
  /** The existing Docker container, named in a missing container's hint (#6631). */
  containerName?: string;
  /** The Compose service, named when it is stopped and offered a start (#9503). */
  composeService?: string;
  /** A Docker connection's runtime setting, named when it is unreachable (#6993). */
  containerRuntime?: string;
  /** The image a new-container Docker connection pulls, named when it fails (#8754). */
  containerImage?: string;
  /** The shell a local connection starts, named in its start-failure hint (#6749). */
  shellProgram?: string;
  /** The WSL distribution, named in a missing distribution's hint (#6991). */
  distribution?: string;
  /** The user a WSL / Docker shell runs as, named when it does not exist (#9507). */
  shellUser?: string;
  /** The port a serial connection opens; a missing one gets quick picks (#6932). */
  serialPort?: string;
  /** The agent hosting a serial session: its host's ports are the picks (#6956). */
  serialAgentId?: string;
}

/**
 * A busy screen's announcement: heading plus one steady detail, joined like
 * {@link ContentOverlay}'s default (no second stop after "…"). Stage changes
 * deliberately do not re-announce.
 */
function busyAnnouncement(heading: string, detail: string): string {
  return `${heading}${/[.…!?:]$/.test(heading) ? " " : ". "}${detail}`;
}

/**
 * Shown over a terminal slot while the backend session is being established —
 * the shared connect surface ({@link ConnectProgress}, #5068) for every shell
 * and connection type.
 *
 * States (highest priority first):
 *   reattaching       — fetching cached scrollback after persistent session reattach
 *   waiting-for-agent — parent agent transport still connecting (stage "Agent")
 *   auto-retrying     — agent session failed, retrying in background; the
 *                       one stop action is Stop reconnecting, as on every
 *                       reconnecting surface (#8642)
 *   connecting        — createTerminal() is in-flight; backend stage reports
 *                       (`connect-progress`) drive the stepper
 *   failed            — spawn failed, timed out or was aborted; Retry or Close tab
 *
 * While busy the one action is Abort (the tab's own × closes it); Abort stops
 * the connect and keeps the tab on a retryable resting state (#1128).
 */
export function TerminalConnectionOverlay({
  tabId,
  panelId,
  tabTitle,
  isVisible,
  sessionType = "",
  viaAgent = false,
  agentId,
  target,
  details = [],
  jumpHosts,
  connectionId,
  keyPath,
  containerName,
  composeService,
  containerRuntime,
  containerImage,
  shellProgram,
  distribution,
  shellUser,
  serialPort,
  serialAgentId,
}: TerminalConnectionOverlayProps) {
  const closeTab = useAppStore((s) => s.closeTab);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const retryTerminalSpawn = useAppStore((s) => s.retryTerminalSpawn);
  const startContainerAndConnect = useAppStore((s) => s.startContainerAndConnect);
  // This tab's last connect asked the backend to start its container (#6993).
  const startRequested = useAppStore((s) => s.terminalStartContainerOnConnect[tabId] ?? false);
  const reconnectTerminal = useAppStore((s) => s.reconnectTerminal);
  const abortTerminalConnect = useAppStore((s) => s.abortTerminalConnect);
  // The connect flag is sourced from the authoritative `session-lifecycle` region
  // (#2205).
  const isConnecting = useProjectedSessionLifecycle(tabId).connecting;
  const autoRetryCount = useAppStore((s) => s.terminalAutoRetryCount[tabId] ?? 0);
  const autoRetryNextAt = useAppStore((s) => s.terminalAutoRetryNextAt[tabId]);
  const waitingForAgent = useAppStore((s) => s.terminalWaitingForAgent[tabId]);
  const isReattaching = useAppStore((s) => s.terminalReattaching[tabId] ?? false);
  const error = useAppStore((s) => s.terminalSpawnErrors[tabId] ?? "");
  // Which card shows, from the one function the tab mark derives from too
  // (#8641), so the tab never says Connected or failed while this card says
  // otherwise.
  const connectPhase = terminalConnectPhase(
    {
      terminalConnecting: { [tabId]: isConnecting },
      terminalSpawnErrors: { [tabId]: error },
      terminalAutoRetryCount: { [tabId]: autoRetryCount },
      terminalWaitingForAgent: waitingForAgent ? { [tabId]: waitingForAgent } : {},
      terminalReattaching: { [tabId]: isReattaching },
    },
    tabId
  );
  // Typed failure kind from the backend's locale-independent error code
  // — the only input, with the backend family, to hint selection.
  const errorKind = useAppStore((s) => s.terminalSpawnErrorKinds[tabId] ?? "other");
  const refusedHostKey = useAppStore((s) => s.terminalRefusedHostKeys[tabId]);
  const acceptedAuthMethods = useAppStore((s) => s.terminalAuthAcceptedMethods[tabId]);
  // The jump host the connect failed at (#8925): named in the heading, its
  // hint shown and its field focused by Edit connection, the same words and
  // field as the editor's Test (#8889).
  const jumpHostFailure = useAppStore((s) => s.terminalJumpHostFailures[tabId]);
  const hopFailure = useMemo(
    () =>
      jumpHostFailure
        ? jumpHostConnectFailure(jumpHostFailure, errorKind, error, connectionId, jumpHosts)
        : null,
    [jumpHostFailure, errorKind, error, connectionId, jumpHosts]
  );
  // The tab's own config: an unsaved session's Edit as connection… starts
  // the editor from it (#10235).
  const tabConfig = useAppStore((s) => s.tabContent[tabId]?.config);
  // Edit connection and where a Ping host / Look up host step runs (#6878),
  // the same as on the session-end strips (#8496); `null`: no step can run.
  const {
    canEdit: canEditSaved,
    editAsConnection,
    networkStepRunLocation: stepRunLocation,
  } = terminalFailureSteps({
    sessionType,
    viaAgent,
    agentId,
    connectionId,
    config: tabConfig,
  });
  // A session never saved is edited as a new connection, in the same slot
  // and with the same focus as Edit connection (#10235).
  const canEdit = canEditSaved || editAsConnection;
  // The latest backend stage report for this tab's attempt (#5068).
  const progress = useTabConnectProgress(tabId);

  // Tick a wall-clock timer while any active connect attempt is in flight so the
  // overlay can flag an unusually slow connect (#1127).
  const isActivelyConnecting = isConnecting || autoRetryCount > 0 || !!waitingForAgent;
  const elapsedSeconds = useElapsed(isActivelyConnecting);

  // Client-side timeout: bound the WaitingForAgent and Connecting waits so a tab
  // can never park on an indefinite spinner (#1129). The deadline lives in the
  // store (set on entry to the timed state), so a remount re-arms the timer for
  // the REMAINING time rather than restarting the countdown (#1263).
  const failTerminalConnectTimeout = useAppStore((s) => s.failTerminalConnectTimeout);
  const connectDeadline = useAppStore((s) => s.terminalConnectDeadline[tabId]);
  const deadlineKind = connectDeadline?.kind;
  // While one of this connect's own SSH prompts is open the deadline is paused
  // (#5243): no countdown is shown and the timer only backs the prompt's own
  // bound. On resume `at` moves out by the paused time, re-arming the timer.
  const deadlinePaused = connectDeadline?.pausedAt !== undefined;
  const deadlineAt = deadlinePaused ? undefined : connectDeadline?.at;
  const firesAt = connectDeadline ? connectDeadlineFiresAt(connectDeadline) : undefined;

  // A Docker image pull can take minutes (#6994). While it keeps reporting
  // progress it is not hung, so every report re-arms the deadline; a pull that
  // stalls still times out a full timeout after its last report.
  const extendConnectDeadline = useAppStore((s) => s.extendConnectDeadline);
  useEffect(() => {
    if (progress?.stage === "pullImage") extendConnectDeadline(tabId);
  }, [progress, tabId, extendConnectDeadline]);

  useEffect(() => {
    if (firesAt === undefined || !deadlineKind) return;
    const id = clock.setTimeout(
      () => failTerminalConnectTimeout(tabId, deadlineKind),
      Math.max(0, firesAt - clock.now())
    );
    return () => clock.clearTimeout(id);
  }, [tabId, firesAt, deadlineKind, failTerminalConnectTimeout]);

  // The ring's start: derived from the stored deadline so it survives a
  // remount; without one (auto-retry, reattach) from when this overlay mounted.
  const mountedAt = useRef(clock.now()).current;
  const startedAt =
    connectDeadline !== undefined && deadlineKind
      ? connectDeadline.at - connectTimeoutMs(deadlineKind)
      : mountedAt;

  const handleCancel = useCallback(() => {
    closeTab(tabId, panelId);
  }, [tabId, panelId, closeTab]);

  const handleRetry = useCallback(() => {
    // Return focus to the terminal once the retry connects (#4513).
    markTerminalRefocusPending(tabId);
    retryTerminalSpawn(tabId);
  }, [tabId, retryTerminalSpawn]);

  // Start container and connect (#6993): retry, starting the stopped container.
  const handleStartContainer = useCallback(() => {
    markTerminalRefocusPending(tabId);
    startContainerAndConnect(tabId);
  }, [tabId, startContainerAndConnect]);

  // Abort: stop the in-flight connect and land on a retryable resting state,
  // keeping the tab open (#1128).
  const handleAbort = useCallback(() => {
    abortTerminalConnect(tabId);
  }, [tabId, abortTerminalConnect]);

  // Edit connection: open the saved connection's editor on the field that most
  // likely needs fixing — the port for a refused connect, the key path for an
  // unusable key, the serial port or container for a device failure (#5183,
  // #6589).
  // A failure at a jump host opens it on that hop's field instead (#8925).
  // A session never saved opens a new connection's editor, prefilled (#10235).
  const handleEdit = useCallback(() => {
    const hopFocus = hopFailure && focusRequestForHopFailure(hopFailure);
    if (!connectionId) {
      if (tabConfig) editSessionAsConnection(tabConfig, errorKind, hopFocus);
      return;
    }
    openConnectionEditorTab(
      connectionId,
      undefined,
      hopFocus ??
        focusRequestForFailure(
          errorKind,
          backendFamilyFromSessionType(sessionType),
          tabConfig?.config
        )
    );
  }, [connectionId, errorKind, sessionType, openConnectionEditorTab, hopFailure, tabConfig]);
  const editLabel = editActionLabel(canEditSaved);

  // Retry now (waiting-for-agent): stop parking on the agent and re-run the
  // spawn immediately. retryTerminalSpawn already clears the waiting flag.
  const handleRetryNowWaiting = useCallback(() => {
    retryTerminalSpawn(tabId);
  }, [tabId, retryTerminalSpawn]);

  // Retry now (auto-retrying): cancel the pending retry-delay loop and kick a
  // fresh attempt at once, mirroring the agent-reconnect restart path.
  const handleRetryNowAutoRetry = useCallback(() => {
    reconnectTerminal(tabId);
  }, [tabId, reconnectTerminal]);

  // Remediation commands are host-OS specific (#1831). The hint is a pure
  // function of (backend family, failure kind) (#2088).
  const platform = getPlatform();
  const backendFamily = backendFamilyFromSessionType(sessionType);
  // What the tab signs in with: a key gets its own hint and Copy public key (#7075).
  const reentryTarget = useCredentialReentryTarget(tabId);
  const hintContext = {
    authMethod: reentryTarget?.authMethod,
    // The key a wrong passphrase did not unlock is named from the tab too (#8841).
    keyPath: keyPath ?? (reentryTarget?.keyPath || undefined),
    containerName,
    composeService,
    containerRuntime,
    shellProgram,
    distribution,
    shellUser,
    savedConnection: connectionId !== undefined,
    acceptedAuthMethods,
  };
  // A stopped container attached to by name can be started from here, and so
  // can a stopped Compose service (#9503); after a start was asked for, a
  // target still not running means the engine refused to start it (#6993).
  const canStartContainer =
    backendFamily === "docker" &&
    errorKind === "not-running" &&
    (containerName !== undefined || composeService !== undefined);
  const startFailed = canStartContainer && startRequested;
  // Another tab already has this serial port open: name it and offer to
  // switch to it instead of retrying (#7109).
  const serialHolder = useSerialPortHolder(
    tabId,
    errorKind === "busy" && backendFamily === "serial"
  );
  const switchToHolder = useSwitchToHolderTab();
  const inTabCopy = serialHolder ? serialPortInTabCopy(serialHolder.title) : null;
  // A jump host's failure is hinted with the hop's own key and method (#8925).
  const hopHint = hopFailure?.hint
    ? { text: hopFailure.hint, ...(hopFailure.command ? { command: hopFailure.command } : {}) }
    : null;
  const hint = startFailed
    ? { text: t("connection.hint.startFailed.docker") }
    : hopFailure
      ? hopHint
      : (inTabCopy?.hint ?? connectionErrorHint(backendFamily, errorKind, platform, hintContext));
  // The default shell cannot start: its fix is in Settings (#6757).
  const showOpenSettings = !viaAgent && shellFixInSettings(backendFamily, errorKind, hintContext);
  // Whether "Update credentials" shows after a rejected sign-in (#6485).
  const canReenter = reentryTarget !== null;
  // A rejected sign-in a new secret can fix, on the resting screen (an abort
  // is not one): a rejected password or key, or a passphrase that does not
  // unlock the key (#8841). A method the server does not accept is not: no
  // secret can fix it (#8842).
  const authFailure = isSecretRejectionKind(errorKind) && error !== ABORTED_CONNECT_MESSAGE;
  // After a rejected sign-in the fix is new credentials, so "Update
  // credentials" is the primary, focused action and Retry, which would send
  // the same ones again, is secondary (#6485).
  const reentryPrimary = authFailure && canReenter;
  // A key on this computer that the server rejected: offer its public key
  // (#7075). An agent-hosted key lives on the agent's host. Not for a
  // passphrase that does not unlock it: the server never saw it (#8841).
  const copyKeyPath =
    authFailure &&
    errorKind === "auth" &&
    reentryTarget?.authMethod === "key" &&
    !reentryTarget.agentHosted
      ? reentryTarget.keyPath
      : "";
  // Beside it, the one-step fix (#10127): install the key with the server's
  // password, as the editor's "Install on server…" does (#7076). Only for a
  // direct SSH connection saved as a connection: an agent's key is elsewhere.
  const tabConnectionId = useAppStore((s) => s.tabContent[tabId]?.connectionId);
  const installSettings =
    copyKeyPath !== "" &&
    !viaAgent &&
    tabConfig?.type === "ssh" &&
    (connectionId ?? tabConnectionId) !== undefined
      ? (tabConfig.config as Record<string, unknown>)
      : null;
  const installOffer = useMemo(
    () =>
      installSettings
        ? {
            target: { settings: installSettings, connectionName: tabTitle },
            onReconnect: handleRetry,
          }
        : undefined,
    [installSettings, tabTitle, handleRetry]
  );
  // The server rejected the sign-in (typed `auth_failed` kind): offer to enter
  // new credentials inline and reconnect (#3089). Its button leads the action
  // row (#8465); the opened form sits in the body and its Reconnect is then
  // the one retry. Leaving the resting screen closes the form.
  const reentry = useCredentialReentry({
    tabId,
    primary: reentryPrimary,
    // Copy public key shows once, beside the hint, not again in the form.
    copyPublicKey: copyKeyPath === "",
    shown:
      isSecretRejectionKind(errorKind) &&
      !isReattaching &&
      !waitingForAgent &&
      autoRetryCount === 0 &&
      !isConnecting,
  });
  const reentryFormOpen = reentry.form !== null;
  const hintCopyTestId =
    errorKind === "agent-auth"
      ? "terminal-connection-agent-copy-btn"
      : errorKind === "key-unusable"
        ? "terminal-connection-key-copy-btn"
        : backendFamily === "wsl"
          ? "terminal-connection-wsl-copy-btn"
          : "terminal-connection-serial-copy-btn";

  const cls = `terminal-connection-overlay${isVisible ? "" : " terminal-connection-overlay--hidden"}`;
  const steps = stepsFor(sessionType, viaAgent, progress?.stage);
  const reported: StepId | undefined =
    progress && steps.includes(progress.stage) ? progress.stage : undefined;
  // Worded for what the connect waits on, and none while a stage still
  // reports progress such as an image pull (#8642).
  const slowText = slowConnectHint({
    phase: "connecting",
    sessionType,
    viaAgent,
    elapsedSeconds,
    msSinceLastReport: progress ? clock.now() - progress.receivedAt : undefined,
  });
  const slowHint = slowText ? (
    <p
      className="terminal-connection-overlay__hint-text"
      data-testid="terminal-connection-slow-hint"
    >
      {slowText}
    </p>
  ) : null;
  // A local shell, WSL or a shell in a running container starts rather than
  // connects: "Starting Zsh…" (#8755), "Couldn't start the shell" (#6749).
  const startsShell = startsAShell(sessionType, containerName !== undefined);
  const common = {
    target: target || tabTitle,
    // A Podman connection's chip says Podman, as its heading does (#8755).
    typeLabel: connectTypeLabel(sessionType, containerRuntime),
    startsShell,
    typeIcon: <ConnectTypeIcon type={sessionType} />,
    details: viaAgent ? [...details, "via agent"] : details,
    startedAt,
    deadlineAt,
    // The live grade reads the phase (`data-phase`) off this (#6268).
    "data-testid": "terminal-connection-progress",
  };
  // Abort stops a first connect; the retry loop's same button says Stop
  // reconnecting, like the reconnect strip and the remote desktop (#8642).
  const stopBtn = (verb: "abort" | "stopReconnecting") => (
    <Button
      size="sm"
      variant="secondary"
      icon={<MEANING_ICONS.stop size={ICON_SIZE.sm} />}
      onClick={handleAbort}
      data-testid="terminal-connection-abort-btn"
    >
      {connectionVerb(verb)}
    </Button>
  );
  const abortBtn = stopBtn("abort");
  const retryNowBtn = (onClick: () => void) => (
    <Button
      size="sm"
      variant="secondary"
      icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
      onClick={onClick}
      data-testid="terminal-connection-retry-now-btn"
    >
      {t("drop.retryNow")}
    </Button>
  );

  if (connectPhase === "restoring") {
    return (
      <div className={cls} data-testid="terminal-connection-overlay">
        <ConnectProgress
          {...common}
          phase="connecting"
          heading="Restoring session…"
          status="Loading cached scrollback from the background session."
          announcement={busyAnnouncement(
            "Restoring session…",
            "Loading cached scrollback from the background session."
          )}
          deadlineAt={undefined}
          timeText=""
        />
      </div>
    );
  }

  if (connectPhase === "waitingForAgent") {
    return (
      <div className={cls} data-testid="terminal-connection-overlay">
        <ConnectProgress
          {...common}
          phase="connecting"
          heading={connectStageHeading(common.target, "agent", startsShell)}
          stages={buildStages(["agent", "start"], "agent")}
          status="Waiting for the agent to connect before starting the session."
          announcement={busyAnnouncement(
            connectStageHeading(common.target, "agent", startsShell),
            "Waiting for the agent to connect before starting the session."
          )}
          timeTestId="terminal-connection-timeout"
          actions={
            <>
              {retryNowBtn(handleRetryNowWaiting)}
              {abortBtn}
            </>
          }
        />
      </div>
    );
  }

  if (connectPhase === "retrying") {
    // The agent first-connect retry follows the shared reconnect policy (#5397):
    // "Attempt n of N · next try in Ns" while a backoff window is open, then
    // "Attempt n of N · Ns elapsed" while the attempt runs. The overlay
    // re-renders every second while retrying (`useElapsed`), so the countdown
    // stays live; only the attempt label is announced, never the ticks.
    const nextInMs = autoRetryNextAt !== undefined ? autoRetryNextAt - clock.now() : 0;
    const attemptLabel = reconnectAttemptLabel(autoRetryCount, MAX_AGENT_SPAWN_ATTEMPTS);
    // The store keeps the spawn error as display text already.
    const lastAttemptError = error;
    return (
      <div className={cls} data-testid="terminal-connection-overlay">
        <ConnectProgress
          {...common}
          phase="retrying"
          attempt={{
            current: autoRetryCount,
            max: MAX_AGENT_SPAWN_ATTEMPTS,
            ...(nextInMs > 0 ? { nextInSeconds: Math.ceil(nextInMs / 1000) } : {}),
          }}
          // Why the previous attempt failed, so the wait is never unexplained.
          status={lastAttemptError ? `Last attempt: ${lastAttemptError}` : undefined}
          announcement={busyAnnouncement(
            reconnectingHeading(common.target, startsShell),
            attemptLabel
          )}
          deadlineAt={undefined}
          timeTestId="terminal-connection-elapsed"
          actions={
            <>
              {retryNowBtn(handleRetryNowAutoRetry)}
              {stopBtn("stopReconnecting")}
            </>
          }
        />
      </div>
    );
  }

  if (connectPhase === "connecting") {
    const current: StepId | undefined = viaAgent ? "start" : reported;
    const stages: ConnectStage[] = buildStages(steps, current);
    // The headline follows the stepper, as a remote desktop's does (#9389):
    // never "Connecting to …" while the stepper is on Authenticate.
    const heading = connectStageHeading(common.target, current, startsShell);
    return (
      <div className={cls} data-testid="terminal-connection-overlay">
        <ConnectProgress
          {...common}
          phase="connecting"
          heading={heading}
          announcement={heading}
          stages={stages}
          status={progress?.status ?? undefined}
          timeTestId="terminal-connection-elapsed"
          actions={abortBtn}
        >
          {slowHint}
        </ConnectProgress>
      </div>
    );
  }

  // Resting: failed, timed out, or aborted by the user.
  const phase: ConnectProgressPhase =
    error === ABORTED_CONNECT_MESSAGE ? "aborted" : errorKind === "timeout" ? "timeout" : "failed";
  // Mark the stage it stopped at — only when it is actually known (a reported
  // stage or an agent session) and there is more than one step (#9663).
  const failedAt: StepId | undefined = viaAgent ? "start" : reported;
  // A rejected sign-in says its reason once, in the hint (#6485, as #6481 for
  // remote desktops); like a network failure's OS detail (#5183), the
  // server's own words go behind "Details". So does the raw text of a missing
  // or stopped container, a missing serial port or an unavailable Docker /
  // Podman, which its hint names (#6588, #6631).
  // A refused start shows the engine's reply inline: it is the reason (#6993).
  const offerStart = phase === "failed" && canStartContainer;
  // A timed-out connect follows the same hint-led rule: its hint says what
  // to check, so "Connection timed out after 30s" goes behind Details too
  // (#7900).
  const detailsOnly =
    (phase === "failed" || phase === "timeout") &&
    !startFailed &&
    error !== "" &&
    (isHintLedErrorKind(errorKind, hint, backendFamily) || (authFailure && hint !== null));
  // A missing key file is fixed in the connection, never by retrying the same
  // path: Edit connection (which focuses Key path, #6589) is the primary,
  // focused action and Retry is secondary (#7900).
  // A sign-in method the server does not accept is fixed the same way
  // (#8842): Edit connection opens the editor at the auth method.
  const editPrimary =
    phase === "failed" && (errorKind === "key-missing" || errorKind === "auth-method") && canEdit;
  const hostKeyRejected = phase === "failed" && errorKind === "host-key-rejected";
  // A host key revoked in known_hosts is refused on every attempt and has no
  // prompt to review (#7818): no Review key and no Retry. The refused key is
  // shown with a copy button, the lead action; Edit connection stays a
  // secondary one, for a wrong host or port (#7859).
  const hostKeyRevoked = phase === "failed" && errorKind === "host-key-revoked";
  const selfExplaining = phase === "failed" && isSelfExplainingErrorKind(errorKind);
  const showSteps = showsRestingStepper(steps, failedAt);
  // A missing serial port offers the ports that are there now (#6932), on
  // the agent's host for an agent-hosted session (#6956).
  const serialPortMissing =
    phase === "failed" &&
    errorKind === "not-found" &&
    backendFamily === "serial" &&
    serialPort !== undefined &&
    (!viaAgent || serialAgentId !== undefined);
  // Same words as the ConnectProgress defaults; spelled out for the announcement.
  const headings: Record<ConnectProgressPhase, string> = {
    // A refused / unreachable / unresolvable host names itself (#5183), as
    // does a missing container or serial port (#6631).
    failed: startFailed
      ? t("connection.heading.startFailed")
      : (hopFailure?.heading ??
        inTabCopy?.heading ??
        connectionErrorHeading(
          errorKind,
          backendFamily,
          startsShell,
          containerRuntime,
          serialPort,
          reentryTarget?.authMethod,
          containerImage,
          composeService
        ) ??
        connectionStateHeading("failed")),
    timeout: hopFailure?.heading ?? restingConnectHeading("timeout", errorKind),
    aborted: restingConnectHeading("aborted", errorKind),
    // A terminal's ended session rests on its own notice, never this overlay.
    ended: connectionStateHeading("ended"),
    connecting: "",
    retrying: "",
  };
  // The actions before Retry: the fix, when it is not a retry.
  const failureLead = hostKeyRejected ? (
    // A deliberate reject is not a failure a retry fixes: offer to review the
    // key again — reconnecting re-opens the trust prompt — instead of a Retry
    // that would loop on it (#5185).
    <Button
      size="sm"
      variant="primary"
      icon={<KeyRound size={ICON_SIZE.sm} />}
      onClick={handleRetry}
      data-testid="terminal-connection-review-key-btn"
    >
      {t("connection.action.reviewKey")}
    </Button>
  ) : hostKeyRevoked ? null : (
    <>
      {/* "Update credentials" leads after a rejected sign-in (#8465). */}
      {reentry.openButton}
      {editPrimary ? (
        <Button
          size="sm"
          variant="primary"
          icon={<Pencil size={ICON_SIZE.sm} />}
          onClick={handleEdit}
          data-testid="terminal-connection-edit-btn"
        >
          {editLabel}
        </Button>
      ) : serialHolder && phase !== "aborted" ? (
        // The port is open in another tab: going there is the fix, so it is
        // the primary, focused action (#7109).
        <Button
          size="sm"
          variant="primary"
          icon={<ArrowRightLeft size={ICON_SIZE.sm} />}
          onClick={() => switchToHolder(serialHolder)}
          data-testid="terminal-connection-switch-tab-btn"
        >
          {t("connection.action.switchToTab")}
        </Button>
      ) : (
        offerStart && (
          // The fix for a stopped container is starting it, so that is the
          // primary, focused action; Retry stays for a container started
          // elsewhere (#6993).
          <Button
            size="sm"
            variant="primary"
            icon={<Play size={ICON_SIZE.sm} />}
            onClick={handleStartContainer}
            data-testid="terminal-connection-start-container-btn"
          >
            {composeService !== undefined
              ? t("connection.action.startService")
              : t("connection.action.startContainer")}
          </Button>
        )
      )}
    </>
  );
  // The actions after Retry: a host that is not there is pinged or looked up
  // (#6833), from this computer or for an agent session from its agent
  // (#6878); a default shell that cannot start is fixed in Settings (#6757).
  const failureAfterRetry =
    phase === "aborted" ? null : (
      <>
        {stepRunLocation !== null && (
          <NetworkStepButton
            errorKind={errorKind}
            // A jump host that is not there is the one to check (#8925).
            host={jumpHostFailure ? jumpHostFailure.host : target}
            connectionId={connectionId}
            runLocation={stepRunLocation}
            testId="terminal-connection-network-step-btn"
          />
        )}
        {showOpenSettings && (
          <Button
            size="sm"
            variant="secondary"
            icon={<Settings size={ICON_SIZE.sm} />}
            onClick={() => openSettingsTab({ category: "general", section: DEFAULT_SHELL_ANCHOR })}
            data-testid="terminal-connection-open-settings-btn"
          >
            {t("connection.action.openSettings")}
          </Button>
        )}
      </>
    );
  return (
    <div className={cls} data-testid="terminal-connection-overlay">
      <ConnectProgress
        {...common}
        phase={phase}
        heading={headings[phase]}
        stages={showSteps ? buildStages(steps, failedAt, true) : undefined}
        // `error` is already the store's display string, not a raw IPC error.
        // A network failure or a rejected sign-in leads with its hint and keeps
        // the raw detail behind a disclosure below it (#5183, #6485).
        // A rejected host key is said once, by the heading and its hint (#5662).
        // An abort is the user's choice, not an error: the heading says it
        // once, with no error box or announcement repeating it (#8041).
        error={
          phase === "aborted" || detailsOnly || selfExplaining || inTabCopy ? undefined : error
        }
        announcement={[
          `${headings[phase]}.`,
          `${tabTitle}:`,
          // The reason is announced in the words it is shown in.
          phase === "aborted"
            ? ""
            : selfExplaining || (authFailure && detailsOnly)
              ? (hint?.text ?? error)
              : error,
        ]
          .join(" ")
          .trim()}
        autoFocusPrimaryAction={isVisible}
        // Only the client's own deadline knows how long it waited.
        timeText={
          error === connectTimeoutMessage("connecting")
            ? `Gave up after ${formatElapsed(Math.round(CONNECTING_TIMEOUT_MS / 1000))}`
            : ""
        }
        actions={
          <ConnectFailureActions
            lead={failureLead}
            // The open re-entry form's Reconnect is the one retry; a rejected
            // or revoked host key is not a failure a retry fixes (#5185, #7818).
            onRetry={hostKeyRejected || hostKeyRevoked || reentryFormOpen ? undefined : handleRetry}
            retrySecondary={Boolean(reentryPrimary || offerStart || serialHolder || editPrimary)}
            afterRetry={failureAfterRetry}
            onEdit={canEdit && !editPrimary && phase !== "aborted" ? handleEdit : undefined}
            editLabel={editLabel}
            onClose={handleCancel}
            testIds={{
              retry: "terminal-connection-retry-btn",
              edit: "terminal-connection-edit-btn",
              close: "terminal-connection-cancel-btn",
            }}
          />
        }
      >
        <ConnectFailureHint hint={hint} copyTestId={hintCopyTestId} />
        {hostKeyRevoked && refusedHostKey && (
          <RefusedHostKeyFacts refusedKey={refusedHostKey} testIdPrefix="terminal-connection" />
        )}
        {copyKeyPath !== "" && (
          <CopyPublicKeyAction
            keyPath={copyKeyPath}
            testIdPrefix="terminal-connection"
            install={installOffer}
          />
        )}
        {reentry.form}
        {serialPortMissing && (
          <SerialPortQuickPicks
            tabId={tabId}
            configuredPort={serialPort}
            connectionId={connectionId}
            agentId={viaAgent ? serialAgentId : undefined}
          />
        )}
        {detailsOnly && <ConnectErrorDetails error={error} />}
      </ConnectProgress>
    </div>
  );
}
