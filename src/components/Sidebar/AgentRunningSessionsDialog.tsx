import React, { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button, ConfirmDialog, EmptyState, Modal, toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { formatRelativeTime } from "@/utils/formatters";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import {
  listAgentHostSessions,
  takeOverAgentSession,
  type AgentHostSessionInfo,
  type AgentHostSessionsResult,
} from "@/services/api";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { ConfirmStopSessionDialog } from "./ConfirmStopSessionDialog";
import { stopAgentSession, stopAgentSessions } from "./agentSessionStop";
import "./AgentRunningSessionsDialog.css";
import { CutName } from "@/components/ui/TruncatedText";

/** Props for {@link AgentRunningSessionsDialog}. */
export interface AgentRunningSessionsDialogProps {
  /** Whether the dialog is open (controlled). */
  open: boolean;
  /** Called with the next open state (close, ESC, or after opening a session). */
  onOpenChange: (open: boolean) => void;
  /** Agent whose host sessions are listed. */
  agentId: string;
  /** Agent display name, shown in the title. */
  agentName: string;
  /**
   * Open a tab bound to the session. Called for "Open" directly and for "Take
   * over" only after the confirmed takeover succeeded.
   */
  onOpenSession: (session: AgentHostSessionInfo) => void;
}

/** Reason shown when the agent predates `connection.list_host_sessions`. */
export const RUNNING_SESSIONS_UNSUPPORTED_REASON =
  "This agent is too old to list running sessions. Update the agent to open or take over sessions from here.";

type LoadState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "loaded"; result: AgentHostSessionsResult };

/** A session's name as the list shows it. */
function sessionTitle(session: AgentHostSessionInfo): string {
  return session.title || `Session ${session.sessionId.slice(0, 8)}`;
}

/** The body of the "Stop all…" confirm: the count, and who else loses a session. */
export function stopAllMessage(
  agentName: string,
  sessions: readonly AgentHostSessionInfo[]
): string {
  const base = tf("runningSessions.stopAll.message", {
    count: sessions.length,
    agent: agentName,
  });
  const others = sessions.filter((s) => s.holder === "other").length;
  if (others === 0) return base;
  const tail = tf(
    others === 1 ? "runningSessions.stopAll.others.one" : "runningSessions.stopAll.others.other",
    { count: others }
  );
  return `${base} ${tail}`;
}

function holderLabel(holder: AgentHostSessionInfo["holder"]): string {
  switch (holder) {
    case "self":
      return "Open on this desktop";
    case "other":
      return "Held by another desktop";
    default:
      return "Unattached";
  }
}

/**
 * Running Sessions (#3369): every session running on an agent's host,
 * including orphans nobody holds (left running unattached after an agent
 * restart) and sessions another desktop holds. "Open" binds a tab to an
 * unattached session; "Take over" — after a confirm, since it evicts the other
 * desktop — takes control and then opens it. Nobody owns an orphan until a user
 * picks it here. "Stop" ends one (#7124) — with the shared background-session
 * confirm, or, for a session another desktop holds, a confirm that says it
 * ends there too — and "Stop all…" ends every listed session after one confirm
 * with the count.
 */
export function AgentRunningSessionsDialog({
  open,
  onOpenChange,
  agentId,
  agentName,
  onOpenSession,
}: AgentRunningSessionsDialogProps): React.ReactElement {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [confirmTakeOver, setConfirmTakeOver] = useState<AgentHostSessionInfo | null>(null);
  const [confirmStop, setConfirmStop] = useState<AgentHostSessionInfo | null>(null);
  const [confirmStopAll, setConfirmStopAll] = useState(false);

  const load = useCallback(async () => {
    setState({ kind: "loading" });
    try {
      const result = await listAgentHostSessions(agentId);
      setState({ kind: "loaded", result });
    } catch (err) {
      frontendLog("running_sessions", `list failed for ${agentId}: ${errorMessage(err)}`);
      setState({ kind: "error", message: errorMessage(err) });
    }
  }, [agentId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const openSession = (session: AgentHostSessionInfo) => {
    onOpenSession(session);
    onOpenChange(false);
  };

  const handleConfirmTakeOver = async (): Promise<void> => {
    const session = confirmTakeOver;
    if (!session) return;
    frontendLog("running_sessions", `take over ${agentId}/${session.sessionId}`);
    await takeOverAgentSession(agentId, session.sessionId);
    setConfirmTakeOver(null);
    openSession(session);
  };

  // Drop stopped sessions from the list; the rest stay as they were.
  const forget = (stopped: ReadonlySet<string>) =>
    setState((prev) =>
      prev.kind === "loaded"
        ? {
            kind: "loaded",
            result: {
              ...prev.result,
              sessions: prev.result.sessions.filter((s) => !stopped.has(s.sessionId)),
            },
          }
        : prev
    );

  // End one listed session. One another desktop holds is taken over first, so
  // the agent lets this desktop end it (#3395: reached only from the confirmed
  // "Stop session" / "Stop all" dialogs, which say it ends there too).
  const endSession = async (session: AgentHostSessionInfo): Promise<void> => {
    if (session.holder === "other") await takeOverAgentSession(agentId, session.sessionId);
    await stopAgentSession(agentId, session);
  };

  const stopOne = async (session: AgentHostSessionInfo): Promise<void> => {
    frontendLog("running_sessions", `stop ${agentId}/${session.sessionId}`);
    try {
      await endSession(session);
      forget(new Set([session.sessionId]));
    } catch (err) {
      frontendLog("running_sessions", `stop failed ${session.sessionId}: ${errorMessage(err)}`);
      toast.failure({
        title: tf("agent.session.stopFailed", { name: sessionTitle(session) }),
        reason: err,
        retry: () => void stopOne(session),
      });
    }
  };

  const handleConfirmStop = () => {
    const session = confirmStop;
    setConfirmStop(null);
    if (session) void stopOne(session);
  };

  const handleConfirmStopAll = async (): Promise<void> => {
    setConfirmStopAll(false);
    if (state.kind !== "loaded") return;
    const sessions = state.result.sessions;
    frontendLog("running_sessions", `stop all ${sessions.length} on ${agentId}`);
    const failed = await stopAgentSessions(agentId, sessions, endSession);
    const failedIds = new Set(failed.map((s) => s.sessionId));
    forget(new Set(sessions.map((s) => s.sessionId).filter((id) => !failedIds.has(id))));
    if (failed.length > 0) {
      toast.failure({
        title:
          failed.length === 1
            ? tf("agent.sessions.stopFailed.one", { agent: agentName })
            : tf("agent.sessions.stopFailed.other", { count: failed.length, agent: agentName }),
      });
    }
  };

  const sessions = state.kind === "loaded" ? state.result.sessions : [];

  let body: React.ReactNode;
  if (state.kind === "loading") {
    body = <EmptyState loading title="Loading running sessions…" />;
  } else if (state.kind === "error") {
    body = (
      <EmptyState
        title={t("runningSessions.listFailed")}
        description={state.message}
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void load()}
            data-testid="running-sessions-retry"
          >
            {t("runningSessions.retry")}
          </Button>
        }
        data-testid="running-sessions-error"
      />
    );
  } else if (!state.result.supported) {
    body = (
      <EmptyState
        title="Not supported by this agent"
        description={RUNNING_SESSIONS_UNSUPPORTED_REASON}
        data-testid="running-sessions-unsupported"
      />
    );
  } else if (state.result.sessions.length === 0) {
    body = (
      <EmptyState
        title="No sessions are running on this agent"
        data-testid="running-sessions-empty"
      />
    );
  } else {
    body = (
      <ul className="running-sessions__list" data-testid="running-sessions-list">
        {state.result.sessions.map((session) => (
          <li
            key={session.sessionId}
            className="running-sessions__row"
            data-testid={`running-session-${session.sessionId}`}
          >
            <div className="running-sessions__info">
              <RunningSessionTitle title={sessionTitle(session)} />
              <span className="running-sessions__meta">
                {session.type} · started {formatRelativeTime(session.createdAt)}
              </span>
            </div>
            <span
              className={`running-sessions__holder running-sessions__holder--${session.holder}`}
              data-testid={`running-session-holder-${session.sessionId}`}
            >
              {holderLabel(session.holder)}
            </span>
            {session.holder === "other" ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setConfirmTakeOver(session)}
                data-testid={`running-session-takeover-${session.sessionId}`}
              >
                Take over
              </Button>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => openSession(session)}
                data-testid={`running-session-open-${session.sessionId}`}
              >
                Open
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setConfirmStop(session)}
              data-testid={`running-session-stop-${session.sessionId}`}
            >
              {t("runningSessions.stop")}
            </Button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title={`Running sessions on ${agentName}`}
        description={`Sessions running on ${agentName}`}
        size="lg"
        data-testid="running-sessions-dialog"
        footer={
          <>
            <Button
              variant="ghost"
              size="sm"
              icon={<RefreshCw size={ICON_SIZE.sm} />}
              onClick={() => void load()}
              data-testid="running-sessions-refresh"
            >
              Refresh
            </Button>
            {sessions.length > 1 && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setConfirmStopAll(true)}
                data-testid="running-sessions-stop-all"
              >
                {t("runningSessions.stopAll")}
              </Button>
            )}
          </>
        }
      >
        {body}
      </Modal>
      <ConfirmDialog
        open={confirmTakeOver !== null}
        title="Take over this session?"
        variant="warn"
        message={
          "Another desktop is using this session. Taking it over moves control to this " +
          'desktop; the other desktop will see "Taken over by another desktop" and can ' +
          "reclaim it."
        }
        confirmLabel="Take over"
        confirmVariant="primary"
        testIdBase="running-session-takeover-confirm"
        data-testid="running-session-takeover-confirm-dialog"
        onConfirm={handleConfirmTakeOver}
        onCancel={() => setConfirmTakeOver(null)}
      />
      <ConfirmStopSessionDialog
        name={confirmStop && confirmStop.holder !== "other" ? sessionTitle(confirmStop) : null}
        onConfirm={handleConfirmStop}
        onCancel={() => setConfirmStop(null)}
      />
      <ConfirmDialog
        open={confirmStop?.holder === "other"}
        title={t("runningSessions.stopOther.title")}
        variant="danger"
        message={
          confirmStop
            ? tf("runningSessions.stopOther.message", { name: sessionTitle(confirmStop) })
            : ""
        }
        confirmLabel="Stop session"
        confirmVariant="danger"
        testIdBase="running-session-stop-other"
        data-testid="running-session-stop-other-dialog"
        onConfirm={handleConfirmStop}
        onCancel={() => setConfirmStop(null)}
      />
      <ConfirmDialog
        open={confirmStopAll}
        title={tf("runningSessions.stopAll.title", { agent: agentName })}
        variant="danger"
        message={stopAllMessage(agentName, sessions)}
        confirmLabel={t("runningSessions.stopAll.confirm")}
        confirmVariant="danger"
        testIdBase="running-sessions-stop-all-confirm"
        data-testid="running-sessions-stop-all-dialog"
        onConfirm={handleConfirmStopAll}
        onCancel={() => setConfirmStopAll(false)}
      />
    </>
  );
}

/** A running session's name, cut in its middle and named in full on hover (#6439). */
function RunningSessionTitle({ title }: { title: string }) {
  return (
    <span className="running-sessions__title">
      <CutName text={title} tooltip />
    </span>
  );
}
