import { useAppStore } from "@/store/appStore";
import { openUpdatesPage } from "@/components/UpdateNotification/openUpdatesPage";
import { useAppInfo } from "@/hooks/useAppInfo";
import { AttentionMark, Badge } from "@/components/ui";
import { appUpdateAttention } from "@/utils/attention";
import { useUpdateChip } from "./useUpdateChip";
import { StatusBarTip } from "./StatusBarTip";

/**
 * Update chip in the status bar. The status bar holds live state only
 * (#5559): the installed version lives in Settings ▸ About, so the chip shows
 * nothing on an up-to-date release build. With an update available it follows
 * the update (#6899, {@link updateChipState}): "Update v<latest>" with an amber
 * or red attention mark (#9495), "Downloading 42%", "Restart to update", or a neutral "Skipped
 * v<latest>". A click always opens something: the update popup (which holds
 * the explicit "Restart to update" button; a chip click never closes
 * sessions), or Settings ▸ Updates for a skipped version. A develop-branch build always shows its "develop" badge.
 */
export function UpdateIndicator() {
  const appInfo = useAppInfo();
  const install = useAppStore((s) => s.appUpdateInstall);
  const chip = useUpdateChip();
  // The same mark and words as the gear button's (#6901, #9495).
  const attention = appUpdateAttention(chip);
  const isDevelop = appInfo?.buildBranch === "develop";

  if (!chip && !isDevelop) return null;

  const handleClick = () => {
    if (chip?.action === "openSettings") {
      openUpdatesPage();
    } else {
      // Un-dismiss so the popup reappears.
      useAppStore.setState({ updateNotificationDismissed: false });
    }
  };

  const title = chip?.title ?? `Develop branch build of termiHub v${appInfo?.version ?? ""}`;

  const content = (
    <>
      {chip?.label}
      {isDevelop && (
        <Badge
          tone="info"
          className="update-indicator__channel"
          data-testid="develop-branch-badge"
          aria-label="Develop branch build"
        >
          develop
        </Badge>
      )}
      {attention && (
        <AttentionMark
          tone={attention.tone}
          className="status-bar__attention-dot"
          testId="update-indicator-dot"
          label={attention.label}
        />
      )}
    </>
  );

  // With no update there is nothing to do: a plain label, not a focusable
  // control that does nothing (#6155).
  if (!chip) {
    return (
      <StatusBarTip content={title}>
        <span className="status-bar__item" data-testid="update-indicator">
          {content}
        </span>
      </StatusBarTip>
    );
  }

  return (
    <StatusBarTip content={title}>
      <button
        type="button"
        className={`status-bar__item status-bar__item--interactive update-indicator--${chip.kind}`}
        onClick={handleClick}
        disabled={install.phase === "restarting"}
        data-testid="update-indicator"
        data-state={chip.kind}
        // An update to take ranks as a warning (#8717): it stays in the bar
        // with the lock, while the bare "develop" badge leaves early.
        data-status-warning={attention ? "true" : undefined}
        style={{ cursor: "pointer" }}
      >
        {content}
      </button>
    </StatusBarTip>
  );
}
