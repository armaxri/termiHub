import { Button } from "@/components/ui";
import { t } from "@/i18n/catalog";

/** Props for {@link StopNowButton}. */
export interface StopNowButtonProps {
  agentId: string;
  /** Lists the sessions and asks before stopping them (`useStopSessionsAndUpdate`). */
  onClick: () => Promise<void>;
}

/** "Stop sessions and update now…" (#7883): a link under the update strip's buttons. */
export function StopNowButton({ agentId, onClick }: StopNowButtonProps) {
  return (
    <Button
      variant="link"
      size="sm"
      className="agent-update-banner__stop-now"
      onClick={onClick}
      errorToast={false}
      data-testid={`agent-update-banner-stop-now-${agentId}`}
    >
      {t("agent.update.stopNow")}
    </Button>
  );
}
