import { Button } from "@/components/ui";
import { t } from "@/i18n/catalog";

/** Props for {@link StopNowButton}. */
export interface StopNowButtonProps {
  agentId: string;
  /** Lists the sessions and asks before stopping them (`useStopSessionsAndUpdate`). */
  onClick: () => Promise<void>;
  /** Whether Tab reaches it: not under the agent's tree row (#9377). Default `true`. */
  tabbable?: boolean;
}

/** "Stop sessions and update now…" (#7883): a link under the update strip's buttons. */
export function StopNowButton({ agentId, onClick, tabbable = true }: StopNowButtonProps) {
  return (
    <Button
      variant="link"
      size="sm"
      className="agent-update-banner__stop-now"
      onClick={onClick}
      errorToast={false}
      tabIndex={tabbable ? undefined : -1}
      data-testid={`agent-update-banner-stop-now-${agentId}`}
    >
      {t("agent.update.stopNow")}
    </Button>
  );
}
