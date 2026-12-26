import type { AgentHostSessionInfo } from "@/services/api";
import { t } from "@/i18n/catalog";
import { TabStatusMark } from "@/components/Terminal/TabStatusMark";
import { BackgroundRunMark } from "./BackgroundSessionMark";

/** Who holds a session running on an agent's host (#7127). */
export type SessionHolder = AgentHostSessionInfo["holder"];

/** Who holds a running session, in words: the mark's tooltip and name (#7127). */
export function holderLabel(holder: SessionHolder): string {
  switch (holder) {
    case "self":
      return t("runningSessions.holder.self");
    case "other":
      return t("runningSessions.holder.other");
    default:
      return t("runningSessions.holder.none");
  }
}

/**
 * The verb that opens a session, by who holds it (#9172): a session open here
 * shows its tab, an unattached one opens in a tab, and one another termiHub
 * holds is taken over after a confirm. The sidebar's session menu and the
 * Running sessions dialog say the same verb for the same session.
 */
export function sessionOpenVerb(holder: SessionHolder): string {
  switch (holder) {
    case "self":
      return t("agent.session.show");
    case "other":
      return t("runningSessions.takeOver");
    default:
      return t("agent.session.open");
  }
}

/** Props of {@link SessionHolderMark}. */
export interface SessionHolderMarkProps {
  holder: SessionHolder;
  /** Test hook. */
  testId?: string;
}

/**
 * Who holds a running session, as the sidebar's rows draw it (#9172): the
 * open tab's mark for a session shown here (as on an "Active sessions" row),
 * the taken-over tab's mark for one another termiHub holds, and the
 * background ∞ for one nobody shows. The words are its tooltip and name.
 */
export function SessionHolderMark({ holder, testId }: SessionHolderMarkProps) {
  const label = holderLabel(holder);
  if (holder === "none") {
    return <BackgroundRunMark runState="running" text={label} testId={testId} />;
  }
  return (
    <TabStatusMark
      status={holder === "self" ? "connected" : "evicted"}
      label={label}
      testId={testId}
      className="agent-node__session-mark"
    />
  );
}
