import { useCallback, useEffect, useState } from "react";
import { Clock } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import type { AgentUpdateRefused, AgentUpdateWaiting } from "@/store/slices/agentsSlice";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { Button, ConfirmDialog, toast, Disclosure } from "@/components/ui";
import {
  cancelAgentDeferredUpdate,
  requestAgentDeferredUpdate,
  requestAgentUpdate,
} from "@/services/api";
import { agentUpdateProgressToastId } from "@/hooks/useAgentUpdateOutcome";
import { isExpectedApplyDisconnect } from "./expectedApplyDisconnect";
import {
  AGENT_UPDATE_MEANING_LOOK,
  agentUpdateOutcomeMeaning,
  describeRefusedUpdate,
  agentUpdateFailureKind,
  isRefusedKind,
  reportAgentUpdateFailure,
} from "./agentUpdateError";
import { backendErrorMessage } from "@/utils/backendErrorCode";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useHostSessions, useStopSessionsAndUpdate } from "./useStopSessionsAndUpdate";
import { StopNowButton } from "./StopNowButton";
import { WaitsForLine } from "./WaitsForLine";
import { t, tf } from "@/i18n/catalog";
import "./AgentUpdateBanner.css";
import { quoteName } from "@/utils/joinWords";

export { waitingForDetail } from "./useStopSessionsAndUpdate";

/** Props for {@link AgentUpdateBanner}. */
export interface AgentUpdateBannerProps {
  /** Id of the agent this banner belongs to. */
  agentId: string;
  /** Display name of the agent, named in the strip's accessible label and the confirm. */
  agentName: string;
  /**
   * The sessions running on this agent, by the labels its "Active sessions"
   * list shows (#5821, #5953). When there are any, the strip counts them and
   * lists them collapsed (#7039) and the apply confirm names them: the agent
   * does not cut them off, it waits for the last one to close before it restarts.
   */
  sessionNames?: readonly string[];
  /**
   * Open the agent's setup (#7882): the way out the strip offers once the
   * agent refused the offered version for a reason setting it up again fixes.
   */
  onSetupAgent?: () => void;
  /**
   * Open the agent's Running sessions… (#7883): the waiting strip links the
   * count of the sessions the update waits for to it.
   */
  onShowRunningSessions?: () => void;
}

/** Whether the agent has a staged update the user has not closed (#1352). */
function useVisibleUpdate(agentId: string) {
  const update = useAppStore((s) => s.agentUpdates[agentId]);
  const dismissed = useAppStore((s) => s.agentUpdatesDismissed[agentId] ?? false);
  return update && update.staged && !dismissed ? update : null;
}

/**
 * The refusal of the version the strip offers, if the agent refused it (#7882).
 * A refusal of an older offer does not count.
 */
function useRefusedUpdate(
  agentId: string,
  update: { availableVersion: string } | null
): AgentUpdateRefused | undefined {
  const refused = useAppStore((s) => s.agentUpdatesRefused[agentId]);
  return update && refused?.version === update.availableVersion ? refused : undefined;
}

/** The update this desktop asked the agent for that has not run yet (#7126). */
function useWaitingUpdate(agentId: string): AgentUpdateWaiting | undefined {
  return useAppStore((s) => s.agentUpdatesWaiting[agentId]);
}

const NO_SESSIONS: readonly string[] = [];

/**
 * The apply click's rejection when the update did not happen (#8258): its
 * failure toast is already up, so the async Button only returns to idle
 * (`errorToast={false}`) and never flashes success over a refusal.
 */
class ApplyNotDoneError extends Error {
  constructor() {
    super("The agent update did not happen");
    this.name = "ApplyNotDoneError";
  }
}

/**
 * The row marker's label while an update waits (#7126): "Update waits for 3
 * sessions to close".
 */
export function waitingMarkerLabel(activeSessions: number): string {
  return activeSessions > 0
    ? `Update waits for ${sessionCount(activeSessions)} to close`
    : "Update waits for the last session to close";
}

/** The one-line strip note while an update waits (#7126). */
export function waitingStripNote(version: string): string {
  return `Updates to v${version} when the last session closes.`;
}

/** The progress toast while the agent restarts into the new version (#7126). */
export function updatingMessage(agentName: string): string {
  return `Updating the agent on ${agentName}…`;
}

/** `1 session` / `2 sessions`. */
function sessionCount(n: number): string {
  return `${n} session${n === 1 ? "" : "s"}`;
}

/** `1 session (bash)` / `2 sessions (bash, bash 2)` (#5953), for the confirm. */
function namedSessions(names: readonly string[]): string {
  return `${sessionCount(names.length)} (${names.join(", ")})`;
}

/**
 * The strip's note while sessions are open (#7039): only the count. The names
 * sit in the collapsed list under the buttons, so a long name never pushes the
 * apply button out of view at 800x600.
 */
export function waitingNote(openSessions: number): string {
  return `Waits for ${openSessions} open session${openSessions === 1 ? "" : "s"} to close.`;
}

/**
 * The apply button says what a click does (#7039): with sessions open it only
 * requests the update, which waits for the last one to close; with none open
 * the agent restarts at once.
 */
export function applyLabel(openSessions: number): string {
  return openSessions > 0 ? "Update when sessions close" : "Restart agent and update";
}

/** `Show 1 session` / `Show 3 sessions`: the summary of the collapsed name list. */
function showSessionsLabel(openSessions: number): string {
  return `Show ${sessionCount(openSessions)}`;
}

/** What an agent row's update marker says, see {@link useAgentUpdateMarker}. */
export interface AgentUpdateMarkerState {
  /** The marker's words, for its tooltip and screen readers. */
  label: string;
  /** A confirmed update waits for the sessions to close (#7126). */
  waiting: boolean;
}

/**
 * What the agent's row marker flags (#5821): a staged update, or a confirmed
 * one waiting for the sessions to close; `null` when there is nothing to flag.
 * The agent header's one mark says it (#8251).
 */
export function useAgentUpdateMarker(agentId: string): AgentUpdateMarkerState | null {
  const update = useVisibleUpdate(agentId);
  const waiting = useWaitingUpdate(agentId);
  // A refused version is not "available": the strip says why (#7882).
  const refused = useRefusedUpdate(agentId, update);
  // A confirmed update stays visible on the row until it runs (#7126).
  if (waiting?.phase === "waiting") {
    return { label: waitingMarkerLabel(waiting.activeSessions), waiting: true };
  }
  if (!update || refused || waiting?.phase === "applying") return null;
  return { label: `Update to v${update.availableVersion} available`, waiting: false };
}

/**
 * Per-agent strip offering to apply a staged deferred update (#1352). A
 * full-width strip under a connected agent's row (#5821: stacked, never three
 * columns squeezed into the narrow sidebar row), shown when the agent has reported a staged update
 * (`agent.update_available`, `staged: true`) that the user has not dismissed.
 *
 * "Apply now" requests the deferred update: when the agent is idle it swaps
 * immediately (`applied: true`); otherwise it defers until the last active
 * session disconnects (`applied: false`, `activeSessions: N`). The staged
 * binary is applied automatically on that last disconnect regardless — the
 * banner just lets the user trigger it sooner, so with sessions open the
 * button reads "Update when sessions close" and only an idle agent offers
 * "Restart agent and update" (#7039). The note gives the open-session count;
 * their names sit in a collapsed list under the buttons, so the strip stays
 * short enough for its primary to show at 800x600. "Later" hides the strip
 * (#5980: "Close" beside "… to close." read as closing the session).
 * Once confirmed, a waiting update stays as a one-line note with Cancel until
 * it runs (#7126); an immediate one shows "Updating the agent on x…", which
 * resolves in place when the agent is back on the new version. A failure
 * names its cause (`agentUpdateError.ts`); a post-apply connection drop is
 * treated as expected. A refusal that applying again cannot get past turns the
 * strip into a refused state for that version, with the one next step that
 * can work (#7882): "Set up agent…", or only Dismiss for a downgrade.
 */
export function AgentUpdateBanner({
  agentId,
  agentName,
  sessionNames = NO_SESSIONS,
  onSetupAgent,
  onShowRunningSessions,
}: AgentUpdateBannerProps) {
  const openSessions = sessionNames.length;
  const update = useVisibleUpdate(agentId);
  const refused = useRefusedUpdate(agentId, update);
  const setRefused = useAppStore((s) => s.setAgentUpdateRefused);
  const [confirming, setConfirming] = useState(false);
  const dismissAgentUpdate = useAppStore((s) => s.dismissAgentUpdate);
  // A coordinated-strategy agent stages its self-update and waits for a
  // coordinated apply (#1351): "Apply now" must go through `agent.request_update`
  // so every *other* connected host is warned and given a clean reconnect
  // window, rather than updated without notice by the plain deferred apply
  // (#1602). Neither path cuts the other hosts off (#4037).
  const { remoteAgents } = useProjectedAgents();
  const isCoordinated =
    remoteAgents.find((a) => a.id === agentId)?.config.updateStrategy === "coordinated";

  const waiting = useWaitingUpdate(agentId);
  const setWaiting = useAppStore((s) => s.setAgentUpdateWaiting);
  const clearWaiting = useAppStore((s) => s.clearAgentUpdateWaiting);
  const targetVersion = update?.availableVersion ?? "";
  const fromVersion = update?.currentVersion;

  // The agent restarts into the new version now: a progress toast that the
  // outcome hook resolves in place once it is back (#7126).
  const markApplying = useCallback(
    (
      notifiedHosts = 0,
      target: { version: string; fromVersion?: string } | undefined = undefined
    ) => {
      setWaiting(agentId, {
        version: target?.version ?? targetVersion,
        fromVersion: target ? target.fromVersion : fromVersion,
        activeSessions: 0,
        phase: "applying",
      });
      // The shared progress toast (#9497): Hide, while the agent restarts.
      toast.progress({
        id: agentUpdateProgressToastId(agentId),
        title: updatingMessage(agentName),
        description:
          notifiedHosts > 0
            ? tf(
                notifiedHosts === 1
                  ? "agent.update.othersTold.one"
                  : "agent.update.othersTold.other",
                { count: notifiedHosts }
              )
            : "It restarts and reconnects on its own.",
      });
    },
    [agentId, agentName, fromVersion, setWaiting, targetVersion]
  );

  // Resolves `true` when the update runs or waits, `false` when it failed
  // (its toast says why).
  const handleApply = useCallback(async (): Promise<boolean> => {
    try {
      const coordinated = isCoordinated ? await requestAgentUpdate(agentId) : null;
      const result = coordinated ?? (await requestAgentDeferredUpdate(agentId));
      if (result.applied) {
        markApplying(coordinated?.notifiedClients ?? 0);
      } else {
        // The strip turns into the waiting note in place (#7126): no toast.
        setWaiting(agentId, {
          version: targetVersion,
          fromVersion,
          activeSessions: result.activeSessions,
          phase: "waiting",
        });
      }
      return true;
    } catch (err) {
      // An immediate apply re-execs the agent, tearing down its transport — so a
      // failure here is expected *only if it was that transport closing*. Decide
      // from the structured error code (`agent_transport_closed`, #2840; an
      // agent-reported `remote_error` fails at once, #3959), falling back to the
      // agent's authoritative connection state (a drop within a short window) for
      // a timeout or uncoded error — never by parsing the error message, which
      // was locale-fragile and over-broad.
      if (await isExpectedApplyDisconnect(agentId, err)) {
        markApplying();
        return true;
      }
      // Applying this version again cannot work: stop offering it (#7882).
      // The strip says so first, so no toast repeats it while it shows (#9169).
      const kind = agentUpdateFailureKind(err);
      if (isRefusedKind(kind)) setRefused(agentId, { version: targetVersion, kind });
      // A real failure: say which (#7126), never the Button's generic toast.
      reportAgentUpdateFailure(
        kind,
        {
          agentName,
          currentVersion: fromVersion,
          targetVersion,
          reason: backendErrorMessage(err),
        },
        {
          testId: `agent-update-error-${agentId}`,
          onRetry: () => void handleApply(),
          // The toast offers the strip's own "Set up agent…" (#8521).
          onSetupAgent,
          agentId,
        }
      );
      return false;
    }
  }, [
    agentId,
    agentName,
    fromVersion,
    isCoordinated,
    markApplying,
    onSetupAgent,
    setRefused,
    setWaiting,
    targetVersion,
  ]);

  // Cancel the wait (#7126): the agent keeps the update staged but does not
  // restart when the last session closes; the strip offers it again.
  const handleCancelWait = useCallback(async (): Promise<void> => {
    try {
      const cancelled = await cancelAgentDeferredUpdate(agentId);
      clearWaiting(agentId);
      if (!cancelled) {
        // toast-policy: explains-outcome — nothing was waiting any more
        toast.info(`The update on ${agentName} already ran.`);
      }
    } catch (err) {
      toast.failure({
        title: `Couldn't cancel the update on ${quoteName(agentName)}`,
        reason: err,
        testId: `agent-update-cancel-error-${agentId}`,
      });
    }
  }, [agentId, agentName, clearWaiting]);

  // Keep the row marker's session count current while the update waits.
  useEffect(() => {
    if (
      waiting?.phase === "waiting" &&
      openSessions > 0 &&
      openSessions !== waiting.activeSessions
    ) {
      setWaiting(agentId, { ...waiting, activeSessions: openSessions });
    }
  }, [agentId, openSessions, setWaiting, waiting]);

  // "Stop sessions and update now…" (#7883). A waiting update is already asked
  // for: the last session ending runs it, so only say it is running now. An
  // offered one is applied once the sessions are gone (or waits for the rest).
  const isWaiting = waiting?.phase === "waiting";
  const proceedAfterStop = useCallback(
    async (failed: number): Promise<void> => {
      if (!isWaiting) {
        await handleApply();
      } else if (failed === 0 && waiting) {
        markApplying(0, waiting);
      }
    },
    [handleApply, isWaiting, markApplying, waiting]
  );
  const stopNow = useStopSessionsAndUpdate({
    agentId,
    agentName,
    version: waiting?.version ?? targetVersion,
    proceed: proceedAfterStop,
  });
  // What the waiting update waits for, by who holds each session (#7883).
  const hostSessions = useHostSessions(
    agentId,
    isWaiting,
    `${openSessions}:${waiting?.activeSessions ?? 0}`
  );

  const handleDismiss = useCallback(() => {
    dismissAgentUpdate(agentId);
  }, [agentId, dismissAgentUpdate]);

  // With sessions open the apply waits for them, so say that first. A failed
  // apply rejects, so the Button never flashes success over it (#8258).
  const handleApplyClick = useCallback(async () => {
    if (openSessions > 0) {
      setConfirming(true);
      return;
    }
    if (!(await handleApply())) throw new ApplyNotDoneError();
  }, [handleApply, openSessions]);

  const handleConfirm = useCallback(async () => {
    await handleApply();
    setConfirming(false);
  }, [handleApply]);

  // The agent is restarting into the new version: the progress toast says so.
  if (waiting?.phase === "applying") return null;

  if (waiting?.phase === "waiting") {
    // A confirmed update stays visible until it runs (#7126): the note, what
    // it waits for (#7883), Cancel and the way to stop the sessions now.
    return (
      <div
        className="agent-update-banner agent-update-banner--waiting"
        role="region"
        aria-label={`Update for ${quoteName(agentName)}`}
        data-testid={`agent-update-banner-${agentId}`}
        data-state="waiting"
      >
        <div className="agent-update-banner__head">
          <Clock size={ICON_SIZE.sm} className="agent-update-banner__icon" aria-hidden="true" />
          <span
            className="agent-update-banner__note agent-update-banner__note--waiting"
            data-testid={`agent-update-banner-note-${agentId}`}
          >
            {waitingStripNote(waiting.version)}
          </span>
        </div>
        <WaitsForLine
          agentId={agentId}
          hostSessions={hostSessions}
          activeSessions={waiting.activeSessions}
          onShowRunningSessions={onShowRunningSessions}
        />
        <div className="agent-update-banner__actions">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleCancelWait}
            errorToast={false}
            data-testid={`agent-update-banner-cancel-${agentId}`}
          >
            Cancel
          </Button>
        </div>
        <StopNowButton agentId={agentId} onClick={stopNow.request} />
        {stopNow.dialog}
      </div>
    );
  }

  // Only surface a staged, undismissed update.
  if (!update) {
    return null;
  }

  if (refused) {
    const copy = describeRefusedUpdate(refused.kind, {
      version: refused.version,
      currentVersion: update.currentVersion,
    });
    const offerSetup = copy.action === "setup" && onSetupAgent !== undefined;
    // The strip draws the meaning the toast for the same event draws (#8244).
    const meaning = agentUpdateOutcomeMeaning(refused.kind);
    const { Icon: MeaningIcon, toneClass } = AGENT_UPDATE_MEANING_LOOK[meaning];
    return (
      <div
        className="agent-update-banner agent-update-banner--refused"
        role="region"
        aria-label={tf("agent.update.refused.region", { agent: agentName })}
        data-testid={`agent-update-banner-${agentId}`}
        data-state="refused"
        data-kind={refused.kind}
        data-meaning={meaning}
      >
        <div className="agent-update-banner__head">
          <MeaningIcon
            size={ICON_SIZE.sm}
            className={`agent-update-banner__icon ${toneClass}`}
            aria-hidden="true"
            data-testid={`agent-update-banner-icon-${agentId}`}
          />
          <strong
            className="agent-update-banner__title"
            data-testid={`agent-update-banner-title-${agentId}`}
          >
            {copy.title}
          </strong>
        </div>
        <span
          className="agent-update-banner__note"
          data-testid={`agent-update-banner-note-${agentId}`}
        >
          {copy.note}
        </span>
        <div className="agent-update-banner__actions">
          {/* Own keys (#8258): never the offer's Button instances, so no
              state of the apply click (its success flash) carries over. */}
          <Button
            key="refused-dismiss"
            variant="ghost"
            size="sm"
            onClick={handleDismiss}
            data-testid={`agent-update-banner-dismiss-${agentId}`}
          >
            {t("agent.update.refused.dismiss")}
          </Button>
          {offerSetup && (
            <Button
              key="refused-setup"
              variant="primary"
              size="sm"
              onClick={onSetupAgent}
              data-testid={`agent-update-banner-setup-${agentId}`}
            >
              {t("agent.update.refused.setup")}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className="agent-update-banner"
      role="region"
      aria-label={`Update for ${quoteName(agentName)}`}
      data-testid={`agent-update-banner-${agentId}`}
    >
      <div className="agent-update-banner__head">
        <MEANING_ICONS.update
          size={ICON_SIZE.sm}
          className="agent-update-banner__icon"
          aria-hidden="true"
        />
        <strong
          className="agent-update-banner__title"
          data-testid={`agent-update-banner-title-${agentId}`}
        >
          Update to v{update.availableVersion} available
        </strong>
      </div>
      <span
        className="agent-update-banner__note"
        data-testid={`agent-update-banner-note-${agentId}`}
      >
        {openSessions > 0 ? waitingNote(openSessions) : "The agent restarts and reconnects."}
      </span>
      <div className="agent-update-banner__actions">
        <Button
          key="offer-later"
          variant="ghost"
          size="sm"
          onClick={handleDismiss}
          data-testid={`agent-update-banner-dismiss-${agentId}`}
        >
          Later
        </Button>
        <Button
          key="offer-apply"
          variant="primary"
          size="sm"
          onClick={handleApplyClick}
          errorToast={false}
          data-testid={`agent-update-banner-apply-${agentId}`}
        >
          {applyLabel(openSessions)}
        </Button>
      </div>
      {openSessions > 0 && (
        // Under the buttons, collapsed (#7039): opening it never moves them.
        <Disclosure
          className="agent-update-banner__sessions"
          data-testid={`agent-update-banner-sessions-${agentId}`}
          summary={showSessionsLabel(openSessions)}
          summaryProps={{ "data-testid": `agent-update-banner-sessions-toggle-${agentId}` }}
        >
          <ul className="agent-update-banner__session-list">
            {sessionNames.map((name, i) => (
              <li
                key={`${i}-${name}`}
                className="agent-update-banner__session"
                title={name}
                data-testid={`agent-update-banner-session-${agentId}-${i}`}
              >
                {name}
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
      {openSessions > 0 && <StopNowButton agentId={agentId} onClick={stopNow.request} />}
      <ConfirmDialog
        open={confirming}
        title={`Update ${quoteName(agentName)}?`}
        message={
          `${namedSessions(sessionNames)} ${openSessions === 1 ? "is" : "are"} open on this ` +
          "agent. They are not interrupted: the agent restarts and updates when the last " +
          "one closes."
        }
        confirmLabel="Update when they close"
        confirmVariant="primary"
        onConfirm={handleConfirm}
        confirmErrorToast={false}
        onCancel={() => setConfirming(false)}
        testIdBase={`agent-update-confirm-${agentId}`}
        data-testid={`agent-update-confirm-${agentId}`}
      />
      {stopNow.dialog}
    </div>
  );
}
