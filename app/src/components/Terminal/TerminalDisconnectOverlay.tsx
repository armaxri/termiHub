import { useCallback, useId } from "react";
import { RefreshCw, Plus, RotateCcw } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import {
  connectionIdentityForTabId,
  isAutoReconnectOffTabId,
  savedConnectionIdForTabId,
  useAppStore,
} from "@/store/appStore";
import { useProjectedSessionLifecycle, useSessionAutoReconnect } from "@/store/useSessionLifecycle";
import { Button, PANE_NOTICE_ICON_SIZE } from "@/components/ui";
import type { TerminalExitInfo } from "@/types/terminal";
import type { SessionEndCause } from "@/types/generated/SessionEndCause";
import { t } from "@/i18n/catalog";
import { backendFamilyFromSessionType, connectionErrorHeading } from "@/utils/connectionErrorHints";
import { useCredentialReentry, useCredentialReentryTarget } from "./CredentialReentry";
import { ConnectFailureCause, connectFailureCauseOf } from "./ConnectFailure";
import { TerminalFailureActions } from "./TerminalFailureActions";
import { TerminalPaneNotice } from "./TerminalPaneNotice";
import {
  disconnectCauseLine,
  disconnectCauseOf,
  dropTransportOf,
  ENTER_TO_RETRY_HINT,
  ENTER_TO_START_NEW_SHELL_HINT,
  isLinkDrop,
  sessionEndActionLabel,
  sessionEndEnterHint,
  sessionEndNoticeFor,
  type DisconnectCause,
  type DropTransport,
  type SessionEndNotice,
} from "./dropCopy";
import { markTerminalRefocusPending } from "./terminalRefocus";
import { START_NEW_SHELL_LABEL } from "./terminalTabMenuItems";
import { TerminalPluginExitOverlay } from "./TerminalPluginExitOverlay";
import { TerminalReconnectStrip } from "./TerminalReconnectStrip";
import { SESSION_END_ICONS, SESSION_END_TONES } from "./sessionEndIcons";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { clock } from "@/utils/clock";
import "./TerminalDisconnectOverlay.css";
import { connectionStateHeading } from "@/utils/connectionStateCopy";
import { sessionUptimeAtExit } from "@/store/sessionUptime";
import { currentAgentsView } from "@/store/agentsBridge";
import { isStartedShell } from "./shellStartFailure";
import { ShellStartFailedNotice } from "./ShellStartFailedNotice";

interface TerminalDisconnectOverlayProps {
  tabId: string;
  /**
   * Whether this tab is the visible one in its panel. Only the active tab's
   * overlay moves focus to its primary action (#4331); background tabs never
   * steal it.
   */
  isActive?: boolean;
}

/**
 * The scrollback stays readable around the notice (#5831): the overlay
 * has no scrim, so it only has to say the scrollback is kept.
 */
const SCROLLBACK_KEPT = t("drop.overlay.scrollbackKept");

/**
 * The root test id of every session-end notice: the system-test harness finds
 * "the disconnect notice" by it, whatever the variant.
 */
const NOTICE_TESTID = "terminal-disconnect-overlay";

/**
 * A lost session's icon: the link dropped and the live session did not survive
 * it, so it draws the terminal's icon for a dropped link, not Disconnect.
 */
const SessionLostIcon = SESSION_END_ICONS.link;

/** The session-end notices' dismiss control. */
const DISMISS_TESTID = "terminal-disconnect-dismiss-btn";

/** What the dismiss "x" does: the notice goes, the scrollback stays. */
const DISMISS_LABEL = t("terminal.notice.dismiss");

/** The connection editor's Auto-reconnect switch. */
const AUTO_RECONNECT_FIELD = "autoReconnect";

/** A tab's disconnect cause and what its cause line needs (#5831). */
interface TabDisconnectCause {
  transport: DropTransport;
  cause: DisconnectCause | undefined;
  /** The serial port path, for a serial tab. */
  device: string | undefined;
  /** The session is a shell termiHub starts (local, WSL, Docker; #8753), also on a connected agent (#9506). */
  startsShell: boolean;
}

/**
 * Classify why `tabId`'s session ended (#5831), from its connection's transport,
 * the region's exit and the link's end cause. Shared by the overlay and the
 * view-mode banner so both say the same.
 */
function disconnectCauseForTab(
  tabId: string,
  exit: TerminalExitInfo | undefined,
  endCause: SessionEndCause | undefined
): TabDisconnectCause {
  const identity = connectionIdentityForTabId(tabId);
  const transport = dropTransportOf(identity);
  return {
    transport,
    cause: disconnectCauseOf({ transport, exit, endCause }),
    device: transport === "serial" ? identity?.target : undefined,
    startsShell: identity ? isStartedShell(identity, agentLinkUp(identity.agentId)) : false,
  };
}

/**
 * Whether the agent `agentId` is connected (#9506): an agent-hosted shell that
 * exited at once while its agent link is up never started, as a direct one.
 */
function agentLinkUp(agentId: string | undefined): boolean {
  if (!agentId) return false;
  return (
    currentAgentsView().remoteAgents.find((a) => a.id === agentId)?.connectionState === "connected"
  );
}

/**
 * The cause line for a tab whose session ended (#5831), or `undefined` when
 * nothing is known about why.
 */
export function disconnectCauseLineForTab(
  tabId: string,
  exit: TerminalExitInfo | undefined,
  endCause: SessionEndCause | undefined
): string | undefined {
  const { transport, cause, device } = disconnectCauseForTab(tabId, exit, endCause);
  return cause ? disconnectCauseLine(cause, { code: exit?.code, device, transport }) : undefined;
}

/**
 * The session-end notice for a tab (#5910): its heading, cause line and
 * whether its action restarts a process or reconnects a link. Shared by the
 * strip and the view-mode banner so both say the same.
 */
export function sessionEndNoticeForTab(
  tabId: string,
  exit: TerminalExitInfo | undefined,
  endCause: SessionEndCause | undefined
): SessionEndNotice {
  const { transport, cause, device, startsShell } = disconnectCauseForTab(tabId, exit, endCause);
  return sessionEndNoticeFor(cause, {
    transport,
    code: exit?.code,
    device,
    startsShell,
    uptimeMs: sessionUptimeAtExit(tabId),
  });
}

/**
 * Shown as a full-width strip at the top of the terminal slot when the session
 * ends or while a reconnect is in progress.
 *
 * Variants (determined from store state, in priority order):
 *   - "session-lost"   — terminal: live agent session unrecoverable, "start new
 *                        shell" (#2512)
 *   - "plugin-exit"    — the sandboxed plugin process crashed / hung / ran out of
 *                        memory / sent invalid data: restart session + close tab
 *                        (#4188, {@link TerminalPluginExitOverlay})
 *   - "reconnecting"   — non-blocking top strip, not an overlay (#5179): the
 *                        agentless countdown + attempt n/N + Cancel (#1962), or
 *                        a spinner + Stop ({@link TerminalReconnectStrip})
 *   - "error"          — "Connection failed" heading, the cause as the connect
 *                        screen says it (hint + Details), Retry with the connect
 *                        screen's Edit connection / Ping host (#8496), and
 *                        "Press Enter to retry" (not after a rejected sign-in)
 *   - "disconnected"   — the session ended: "Process exited (code N)" + Restart
 *                        for a process, "Session disconnected" + Reconnect for
 *                        a dropped link (#5910), with a "Press Enter to …" hint
 *
 * One dismiss control for every variant: the strip's "x" (#5955). A "View
 * scrollback" button beside it did the same and read as if the scrollback
 * were hidden, so it is gone.
 *
 * The scrollback buffer is always preserved and fully visible: every variant is
 * a strip that pushes the terminal down below it (#5908, #8040: {@link TerminalPaneNotice}),
 * so no output line is covered and all of it stays selectable.
 */
export function TerminalDisconnectOverlay({
  tabId,
  isActive = false,
}: TerminalDisconnectOverlayProps) {
  const reconnectTerminal = useAppStore((s) => s.reconnectTerminal);
  const dismissTerminalDisconnect = useAppStore((s) => s.dismissTerminalDisconnect);
  const startFreshShellForTab = useAppStore((s) => s.startFreshShellForTab);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  // The disconnect error, reconnect flag and the reconnect-trigger error are all
  // sourced from the authoritative `session-lifecycle` region (#2205). #2442 added the
  // region's distinct `reconnectError` field + `session.reconnectTrigger` intent
  // so the trigger error is region-owned rather than read from appStore directly.
  const lifecycle = useProjectedSessionLifecycle(tabId);
  const disconnectError = lifecycle.disconnectError;
  // Terminal, non-retryable auth rejection: same error overlay treatment
  // as a plain failure, but with auth-specific heading/subheading wording.
  const isAuthFailed = lifecycle.authFailed;
  const isReconnecting = lifecycle.reconnecting;
  const reconnectTriggerError = lifecycle.reconnectTriggerError;
  // Terminal session-lost state (#2512): a resilient agent tab reconnected its
  // transport but its live agent session could not be recovered. Sourced from the
  // projected region (no appStore twin); the backend redrive emits it server-side.
  const isSessionLost = lifecycle.sessionLost;
  const sessionLostError = lifecycle.sessionLostError;
  // The auto-reconnect gate reads the same projected-with-fallback loop detail as
  // the countdown overlay itself, so the region drives which variant shows (#2204).
  const autoReconnectActive = useSessionAutoReconnect(tabId) !== undefined;
  // Exit-cause render cut (#2615 / #2625): the clean/dropped heading + subheading
  // are derived purely from the region's `exit` metadata (the per-client
  // `appStore.terminalExitInfo` slice was deleted).
  const exitInfo = lifecycle.exitInfo;
  // Why the session ended (#5831): one cause line in every variant. The link's
  // end cause outlives the exit (a reconnect loop clears the exit), so the
  // give-up overlay can still say why the session dropped.
  const { transport, cause, device, startsShell } = disconnectCauseForTab(
    tabId,
    exitInfo,
    lifecycle.endCause
  );
  // The connection's backend family, which picks a failure's hint (#8496).
  const family = backendFamilyFromSessionType(connectionIdentityForTabId(tabId)?.sessionType ?? "");
  // A dropped link on a connection with auto-reconnect off says so and where to
  // turn it on (#5831), so the manual overlay is never a surprise.
  const autoReconnectOff = isLinkDrop(cause) && isAutoReconnectOffTabId(tabId);
  // With a saved connection, the note links straight to its Auto-reconnect
  // switch (#7545); without one there is no editor to open, so the note says
  // where the setting lives instead.
  const savedConnectionId = autoReconnectOff ? savedConnectionIdForTabId(tabId) : undefined;
  const telnet = transport === "telnet";
  const autoReconnectOffNote = savedConnectionId
    ? t(telnet ? "drop.autoReconnectOffTelnetShort" : "drop.autoReconnectOffShort")
    : t(telnet ? "drop.autoReconnectOffTelnet" : "drop.autoReconnectOff");
  // The error text is part of each failure overlay's accessible description.
  const errorTextId = useId();
  // Whether "Update credentials" shows after a rejected sign-in (#6485).
  const reentryTarget = useCredentialReentryTarget(tabId);
  const canReenter = reentryTarget !== null;
  // After a rejected sign-in the fix is new credentials, so "Update
  // credentials" is the primary, focused action and Retry is secondary.
  const reentryPrimary = lifecycle.authFailed && canReenter;
  // Its button joins Retry in the strip's action row, as every session-end
  // strip lays out its actions (#7934); the opened form goes in the body. It
  // is shown only by the auth-failed strip below, so leaving that strip
  // closes the form.
  const authFailedStripShown =
    lifecycle.authFailed &&
    Boolean(disconnectError) &&
    !isSessionLost &&
    !lifecycle.pluginExit &&
    !autoReconnectActive &&
    !isReconnecting;
  const reentry = useCredentialReentry({
    tabId,
    primary: reentryPrimary,
    shown: authFailedStripShown,
  });

  // A user-started reconnect returns focus to the terminal once the session is
  // back, unless the user has moved focus elsewhere meanwhile (#4513).
  const handleReconnect = useCallback(() => {
    markTerminalRefocusPending(tabId);
    reconnectTerminal(tabId);
  }, [tabId, reconnectTerminal]);

  const handleDismiss = useCallback(() => {
    dismissTerminalDisconnect(tabId);
  }, [tabId, dismissTerminalDisconnect]);

  // Open the saved connection's editor on its Auto-reconnect switch (#7545).
  const handleTurnOnAutoReconnect = useCallback(() => {
    if (!savedConnectionId) return;
    openConnectionEditorTab(savedConnectionId, undefined, {
      field: AUTO_RECONNECT_FIELD,
      nonce: clock.now(),
    });
  }, [savedConnectionId, openConnectionEditorTab]);

  const handleStartNewShell = useCallback(() => {
    markTerminalRefocusPending(tabId);
    startFreshShellForTab(tabId);
  }, [tabId, startFreshShellForTab]);

  // Session-lost (#2512) is terminal and takes precedence over every other
  // variant: the live agent session could not be recovered, so the tab offers an
  // explicit "start new shell" rather than a reconnect — never a silent new shell.
  if (isSessionLost) {
    return (
      <TerminalPaneNotice
        variant="session-lost"
        tone="error"
        onDismiss={handleDismiss}
        dismissLabel={DISMISS_LABEL}
        data-testid={NOTICE_TESTID}
        dismissTestId={DISMISS_TESTID}
        bodyTestId="terminal-session-lost"
        icon={
          <SessionLostIcon size={PANE_NOTICE_ICON_SIZE} data-testid="terminal-session-lost-icon" />
        }
        heading="Session lost"
        // Says "Press Enter to …" as every session-end notice does (#9117).
        subheading={`The connection was restored, but the live session could not be recovered. Its process has ended. ${SCROLLBACK_KEPT} ${ENTER_TO_START_NEW_SHELL_HINT}`}
        announce="assertive"
        // Without a backend cause, the heading + subheading are announced.
        announcement={
          sessionLostError
            ? `Session lost. ${connectFailureCauseOf(sessionLostError, family).message}`
            : undefined
        }
        describedBy={sessionLostError ? errorTextId : undefined}
        autoFocusPrimaryAction={isActive}
        actions={
          <Button
            variant="primary"
            size="sm"
            icon={<Plus size={ICON_SIZE.sm} />}
            onClick={handleStartNewShell}
            data-testid="terminal-session-lost-new-shell-btn"
          >
            {START_NEW_SHELL_LABEL}
          </Button>
        }
      >
        {sessionLostError && (
          <ConnectFailureCause
            cause={connectFailureCauseOf(sessionLostError, family)}
            testId="terminal-session-lost-error-box"
            textId={errorTextId}
          />
        )}
      </TerminalPaneNotice>
    );
  }

  // A plugin tab whose sandboxed plugin process failed (#4188): the plugin
  // crash overlay with the cause and a manual Restart session (plugin types
  // have no auto-reconnect).
  if (lifecycle.pluginExit) {
    return (
      <TerminalPluginExitOverlay tabId={tabId} exit={lifecycle.pluginExit} isActive={isActive} />
    );
  }

  // A running reconnect — the agentless backoff loop (#1962, waiting or
  // connecting) or a plain in-flight reconnect — is not a terminal state, so it
  // renders as a non-blocking strip at the top of the terminal (#5179): the
  // scrollback stays readable and selectable while the attempts run. Only the
  // terminal states below keep the full overlay.
  if (autoReconnectActive || isReconnecting) {
    return <TerminalReconnectStrip tabId={tabId} reconnectTriggerError={reconnectTriggerError} />;
  }

  if (disconnectError) {
    // Every reconnect attempt failed (#6159): the connection failed, and
    // Retry tries it again. A rejected sign-in is headed like on the connect
    // screen (#8465).
    const errorHeading = isAuthFailed
      ? (connectionErrorHeading(
          "auth",
          family,
          false,
          undefined,
          undefined,
          reentryTarget?.authMethod
        ) ?? connectionStateHeading("failed"))
      : connectionStateHeading("failed");
    // The cause reads as on the connect screen (#8496): the hint, with the
    // backend's words behind "Details". A rejected sign-in's hint follows its
    // method (#6485, #7075).
    const failure = connectFailureCauseOf(disconnectError, family, {
      kind: isAuthFailed ? "auth" : undefined,
      context: { authMethod: reentryTarget?.authMethod },
    });
    return (
      <TerminalPaneNotice
        variant="failed"
        cause={cause}
        tone="error"
        onDismiss={handleDismiss}
        dismissLabel={DISMISS_LABEL}
        data-testid={NOTICE_TESTID}
        dismissTestId={DISMISS_TESTID}
        icon={
          <MEANING_ICONS.failure
            className={MEANING_TONE_CLASS.failure}
            size={PANE_NOTICE_ICON_SIZE}
          />
        }
        heading={errorHeading}
        announce="assertive"
        announcement={`${errorHeading}. ${failure.hint?.text ?? failure.message}`}
        describedBy={errorTextId}
        autoFocusPrimaryAction={isActive}
        subheading={
          isAuthFailed
            ? SCROLLBACK_KEPT
            : [
                isLinkDrop(cause) && cause ? disconnectCauseLine(cause, { device }) : null,
                "All reconnect attempts were exhausted.",
                SCROLLBACK_KEPT,
                // Enter in the terminal retries, as the Retry button does (#8496).
                ENTER_TO_RETRY_HINT,
              ]
                .filter(Boolean)
                .join(" ")
        }
        actions={
          <TerminalFailureActions
            tabId={tabId}
            kind={failure.kind}
            // Primary first (#7934): "Update credentials" after a rejected
            // sign-in; the open re-entry form's Reconnect is the one retry (#8465).
            lead={reentry.openButton}
            onRetry={reentry.form === null ? handleReconnect : undefined}
            retrySecondary={reentryPrimary}
            testIds={{
              retry: "terminal-disconnect-reconnect-btn",
              edit: "terminal-disconnect-edit-btn",
              networkStep: "terminal-disconnect-network-step-btn",
            }}
          />
        }
      >
        <ConnectFailureCause
          cause={failure}
          testId="terminal-disconnect-error-box"
          textId={errorTextId}
        />
        {/* A rejected credential: offer to enter a new one inline
                rather than only re-sending the rejected one (#3089), as the
                primary action (#6485); the opened form sits in the body. */}
        {reentry.form}
      </TerminalPaneNotice>
    );
  }

  // A process that exits is not a lost connection (#5910): the heading, icon
  // and action follow the kind of end.
  const notice = sessionEndNoticeFor(cause, {
    transport,
    code: exitInfo?.code,
    device,
    startsShell,
    uptimeMs: sessionUptimeAtExit(tabId),
  });
  if (notice.startFailed) {
    return (
      <ShellStartFailedNotice
        tabId={tabId}
        notice={notice}
        isActive={isActive}
        onRestart={handleReconnect}
        onDismiss={handleDismiss}
      />
    );
  }
  const EndIcon = SESSION_END_ICONS[notice.kind];
  const actionLabel = sessionEndActionLabel(notice.action);
  // Every kind of end says the same "Press Enter to …" as the view-mode
  // banner (#5955): Enter runs the strip's action, from its button or the
  // terminal.
  const subheading = [notice.causeLine, SCROLLBACK_KEPT, sessionEndEnterHint(notice.action)]
    .filter(Boolean)
    .join(" ");

  return (
    <TerminalPaneNotice
      variant="disconnected"
      cause={cause ?? "lost"}
      tone={SESSION_END_TONES[notice.kind]}
      onDismiss={handleDismiss}
      dismissLabel={DISMISS_LABEL}
      data-testid={NOTICE_TESTID}
      dismissTestId={DISMISS_TESTID}
      icon={
        <EndIcon
          size={PANE_NOTICE_ICON_SIZE}
          data-testid={`terminal-disconnect-icon-${notice.kind}`}
        />
      }
      heading={notice.heading}
      subheading={subheading}
      announce="polite"
      autoFocusPrimaryAction={isActive}
      actions={
        <Button
          variant="primary"
          size="sm"
          icon={
            notice.action === "restart" ? (
              <RotateCcw size={ICON_SIZE.sm} />
            ) : (
              <RefreshCw size={ICON_SIZE.sm} />
            )
          }
          onClick={handleReconnect}
          data-testid="terminal-disconnect-reconnect-btn"
          data-action={notice.action}
        >
          {actionLabel}
        </Button>
      }
    >
      {autoReconnectOff && (
        <p
          className="terminal-disconnect-overlay__note"
          data-testid="terminal-disconnect-auto-reconnect-off"
        >
          {autoReconnectOffNote}
          {savedConnectionId && (
            <>
              {" "}
              <Button
                variant="link"
                size="xs"
                className="terminal-disconnect-overlay__note-link"
                onClick={handleTurnOnAutoReconnect}
                data-testid="terminal-disconnect-turn-on-auto-reconnect"
              >
                {t("drop.turnOnAutoReconnect")}
              </Button>
            </>
          )}
        </p>
      )}
    </TerminalPaneNotice>
  );
}
