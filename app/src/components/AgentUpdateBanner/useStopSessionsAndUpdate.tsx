import { useCallback, useEffect, useState, type ReactElement } from "react";
import { ConfirmDialog, toast } from "@/components/ui";
import { listAgentHostSessions, type AgentHostSessionInfo } from "@/services/api";
import { endListedAgentSession, stopAgentSessions } from "@/components/Sidebar/agentSessionStop";
import { sessionTitle } from "@/components/Sidebar/AgentRunningSessionsDialog";
import { holderLabel } from "@/components/Sidebar/AgentNode/SessionHolderMark";
import { STOP_ALL_LIST_CAP } from "@/hooks/useServiceLifecycleConfirm";
import { t, tf } from "@/i18n/catalog";

type Holder = AgentHostSessionInfo["holder"];

/**
 * Which of the sessions an update waits for this termiHub does not show
 * (#7883): "1 unattached, 1 in another termiHub". Empty when every one is
 * open here; those open here are counted only beside the others.
 */
export function waitingForDetail(sessions: readonly { holder: Holder }[]): string {
  const count = (holder: Holder) => sessions.filter((s) => s.holder === holder).length;
  const self = count("self");
  const none = count("none");
  const other = count("other");
  if (none === 0 && other === 0) return "";
  const parts: string[] = [];
  if (self > 0) parts.push(tf("agent.update.waitsFor.self", { count: self }));
  if (none > 0) parts.push(tf("agent.update.waitsFor.none", { count: none }));
  if (other > 0) parts.push(tf("agent.update.waitsFor.other", { count: other }));
  return parts.join(", ");
}

/** `1 session` / `3 sessions`: the count the waiting strip links. */
export function waitingForCount(count: number): string {
  return count === 1
    ? t("agent.update.waitsFor.count.one")
    : tf("agent.update.waitsFor.count.other", { count });
}

/**
 * Every session running on the agent's host while `enabled` (#7883), with who
 * holds it, or `null` while unknown: not listed yet, the list failed, or the
 * agent is too old to list them. Listed again whenever `refreshKey` changes.
 */
export function useHostSessions(
  agentId: string,
  enabled: boolean,
  refreshKey: string
): readonly AgentHostSessionInfo[] | null {
  const [sessions, setSessions] = useState<readonly AgentHostSessionInfo[] | null>(null);
  useEffect(() => {
    if (!enabled) {
      setSessions(null);
      return;
    }
    let live = true;
    listAgentHostSessions(agentId).then(
      (result) => {
        if (live) setSessions(result?.supported ? result.sessions : null);
      },
      () => {
        if (live) setSessions(null);
      }
    );
    return () => {
      live = false;
    };
  }, [agentId, enabled, refreshKey]);
  return sessions;
}

/** The confirm's body: what ends and what follows, then one line per session, capped. */
function confirmBody(
  sessions: readonly AgentHostSessionInfo[],
  version: string,
  testId: string
): ReactElement {
  const shown =
    sessions.length > STOP_ALL_LIST_CAP ? sessions.slice(0, STOP_ALL_LIST_CAP - 1) : sessions;
  const more = sessions.length - shown.length;
  const others = sessions.filter((s) => s.holder === "other").length;
  return (
    <div className="ui-confirm__body">
      <p>
        {tf(
          sessions.length === 1
            ? "agent.update.stopNow.lead.one"
            : "agent.update.stopNow.lead.other",
          { version }
        )}
      </p>
      <ul className="ui-confirm__list" data-testid={`${testId}-list`}>
        {shown.map((s) => (
          <li key={s.sessionId} className="ui-confirm__list-item">
            {tf("agent.update.stopNow.item", {
              name: sessionTitle(s),
              holder: holderLabel(s.holder),
            })}
          </li>
        ))}
        {more > 0 && (
          <li className="ui-confirm__list-more">
            {tf("service.confirm.stopAll.more", { count: more })}
          </li>
        )}
      </ul>
      {others > 0 && (
        <p className="agent-update-stop-now__others">
          {tf(
            others === 1
              ? "runningSessions.stopAll.others.one"
              : "runningSessions.stopAll.others.other",
            { count: others }
          )}
        </p>
      )}
    </div>
  );
}

/** Options for {@link useStopSessionsAndUpdate}. */
export interface StopSessionsAndUpdateOptions {
  agentId: string;
  agentName: string;
  /** The version the agent restarts into, named in the confirm. */
  version: string;
  /**
   * Run the update once the sessions were stopped, with how many could not be
   * (0 when every one ended). Also called with 0 when none was running.
   */
  proceed: (failed: number) => void | Promise<void>;
}

/** What {@link useStopSessionsAndUpdate} gives the strip. */
export interface StopSessionsAndUpdate {
  /** Lists the agent's sessions and asks before stopping them. */
  request: () => Promise<void>;
  /** The confirm; render it in whichever strip shows. */
  dialog: ReactElement;
}

/**
 * "Stop sessions and update now…" (#7883): an update waiting for sessions that
 * may never close (a running job, a detached shell, a session another termiHub
 * holds) gets a way forward. It lists every session on the agent's host, asks
 * in the Stop all style (#7875: the count in the title, one line per session
 * with who holds it, capped, and who else loses one), ends them (a session
 * another termiHub holds is taken over first, as Running sessions… does) and
 * then runs the update.
 */
export function useStopSessionsAndUpdate({
  agentId,
  agentName,
  version,
  proceed,
}: StopSessionsAndUpdateOptions): StopSessionsAndUpdate {
  const [pending, setPending] = useState<readonly AgentHostSessionInfo[] | null>(null);
  const testId = `agent-update-stop-now-confirm-${agentId}`;

  const request = useCallback(async (): Promise<void> => {
    let sessions: readonly AgentHostSessionInfo[];
    try {
      const result = await listAgentHostSessions(agentId);
      if (!result.supported) {
        toast.failure({
          title: tf("agent.update.stopNow.listFailed", { agent: agentName }),
          reason: t("agent.update.stopNow.unsupported"),
          testId: `agent-update-stop-now-error-${agentId}`,
        });
        return;
      }
      sessions = result.sessions;
    } catch (err) {
      toast.failure({
        title: tf("agent.update.stopNow.listFailed", { agent: agentName }),
        reason: err,
        retry: () => void request(),
        testId: `agent-update-stop-now-error-${agentId}`,
      });
      return;
    }
    if (sessions.length === 0) {
      await proceed(0);
      return;
    }
    setPending(sessions);
  }, [agentId, agentName, proceed]);

  const confirm = useCallback(async (): Promise<void> => {
    const sessions = pending ?? [];
    setPending(null);
    const failed = await stopAgentSessions(agentId, sessions, (s) =>
      endListedAgentSession(agentId, s)
    );
    if (failed.length > 0) {
      toast.failure({
        title:
          failed.length === 1
            ? tf("agent.sessions.stopFailed.one", { agent: agentName })
            : tf("agent.sessions.stopFailed.other", { count: failed.length, agent: agentName }),
      });
    }
    await proceed(failed.length);
  }, [agentId, agentName, pending, proceed]);

  const count = pending?.length ?? 0;
  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      title={tf(
        count === 1 ? "agent.update.stopNow.title.one" : "agent.update.stopNow.title.other",
        { count, agent: agentName }
      )}
      variant="danger"
      message={pending ? confirmBody(pending, version, testId) : ""}
      confirmLabel={t("agent.update.stopNow.confirm")}
      confirmVariant="danger"
      onConfirm={confirm}
      confirmErrorToast={false}
      onCancel={() => setPending(null)}
      testIdBase={testId}
      data-testid={testId}
    />
  );

  return { request, dialog };
}
