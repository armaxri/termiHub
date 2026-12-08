import { useAppStore } from "@/store/appStore";
import { useAppInfo } from "@/hooks/useAppInfo";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { StatusDot } from "@/components/ui";
import { restartToUpdate } from "@/components/UpdateNotification/appUpdateActions";
import { updateChipState } from "./updateChipState";

/**
 * Update chip in the status bar. The status bar holds live state only
 * (#5559): the installed version lives in Settings ▸ About, so the chip shows
 * nothing on an up-to-date release build. With an update available it follows
 * the update (#6899, {@link updateChipState}): "Update v<latest>" with an amber
 * or red dot, "Downloading 42%", "Restart to update", or a neutral "Skipped
 * v<latest>". A click always does something: it re-shows the update popup,
 * restarts into a downloaded update, or opens Settings ▸ Updates for a skipped
 * version. A develop-branch build always shows its "develop" badge.
 */
export function UpdateIndicator() {
  const appInfo = useAppInfo();
  const updateInfo = useAppStore((s) => s.updateInfo);
  const updateCheckState = useAppStore((s) => s.updateCheckState);
  const install = useAppStore((s) => s.appUpdateInstall);
  const skippedVersion = useProjectedSettings().updates?.skippedVersion;

  const update = updateCheckState === "available" && updateInfo?.available ? updateInfo : null;
  const chip = update ? updateChipState(update, install, skippedVersion) : null;
  const isDevelop = appInfo?.buildBranch === "develop";

  if (!chip && !isDevelop) return null;

  const handleClick = async () => {
    const store = useAppStore.getState();
    switch (chip?.action) {
      case "restart":
        // The same path as the popup's and the toast's "Restart to update".
        await restartToUpdate("update-indicator");
        return;
      case "openSettings":
        store.openSettingsTab({ category: "updates" });
        return;
      default:
        // Un-dismiss so the popup reappears.
        useAppStore.setState({ updateNotificationDismissed: false });
    }
  };

  const title = chip?.title ?? `Develop branch build of termiHub v${appInfo?.version ?? ""}`;

  const content = (
    <>
      {chip?.label}
      {isDevelop && (
        <span
          className="update-indicator__develop-badge"
          data-testid="develop-branch-badge"
          aria-label="Develop branch build"
        >
          develop
        </span>
      )}
      {chip?.dot && (
        <StatusDot
          tone={chip.dot}
          size="sm"
          className="update-indicator__dot"
          testId="update-indicator-dot"
          label={chip.dot === "error" ? "Security update available" : "Update available"}
        />
      )}
    </>
  );

  // With no update there is nothing to do: a plain label, not a focusable
  // control that does nothing (#6155).
  if (!chip) {
    return (
      <span className="status-bar__item" title={title} data-testid="update-indicator">
        {content}
      </span>
    );
  }

  return (
    <button
      type="button"
      className={`status-bar__item status-bar__item--interactive update-indicator--${chip.kind}`}
      onClick={() => void handleClick()}
      disabled={install.phase === "restarting"}
      title={title}
      data-testid="update-indicator"
      data-state={chip.kind}
      style={{ cursor: "pointer" }}
    >
      {content}
    </button>
  );
}
