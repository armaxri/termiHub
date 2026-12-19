import { RefreshCw } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Button } from "@/components/ui/Button";
import { ICON_SIZE } from "@/components/ui/iconSize";

/** Props for {@link WslNoDistributionsNotice}. */
export interface WslNoDistributionsNoticeProps {
  /**
   * Re-detect the installed distributions. Absent where this computer cannot
   * re-detect them (an agent's WSL form), so no Refresh is offered.
   */
  onRefresh?: () => Promise<void>;
}

/**
 * Shown in place of the WSL form's empty Distribution select when no
 * distribution is installed (#6991): what is missing, the command that
 * installs one, and a Refresh once it is installed.
 */
export function WslNoDistributionsNotice({ onRefresh }: WslNoDistributionsNoticeProps) {
  return (
    <div
      className="settings-form__notice settings-form__notice--warning"
      role="note"
      data-testid="wsl-no-distributions-notice"
    >
      <MEANING_ICONS.warning
        className={MEANING_TONE_CLASS.warning}
        size={ICON_SIZE.sm}
        aria-hidden="true"
      />
      <span className="settings-form__notice-text">
        No WSL distributions are installed. Install one with <code>wsl --install</code>
        {onRefresh ? ", then refresh." : "."}
      </span>
      {onRefresh && (
        <Button
          size="xs"
          variant="secondary"
          icon={<RefreshCw size={ICON_SIZE.xs} />}
          onClick={onRefresh}
          data-testid="wsl-no-distributions-refresh"
        >
          Refresh
        </Button>
      )}
    </div>
  );
}
