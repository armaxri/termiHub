import { RefreshCw } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Button } from "@/components/ui/Button";
import { ICON_SIZE } from "@/components/ui/iconSize";

/**
 * Key of the WSL schema's notice for an unreadable distribution list; mirrors
 * `LIST_UNREADABLE_NOTICE_KEY` in `crates/core/src/backends/wsl_schema.rs`.
 */
export const WSL_LIST_UNREADABLE_NOTICE_KEY = "distributionListUnreadable";

/** The command the "couldn't list" message names, shown as code (#8848). */
const STATUS_COMMAND = "wsl --status";

/** Props for {@link WslNoDistributionsNotice}. */
export interface WslNoDistributionsNoticeProps {
  /**
   * Re-detect the installed distributions. Absent where this computer cannot
   * re-detect them (an agent's WSL form), so no Refresh is offered.
   */
  onRefresh?: () => Promise<void>;
  /**
   * Set when the distribution list could not be read (#8848): the schema's
   * message, naming the reason. The notice then says so instead of "none
   * installed", and the form takes a typed distribution name.
   */
  unreadableMessage?: string;
}

/** `message` with the {@link STATUS_COMMAND} it names shown as code. */
function withStatusCommand(message: string) {
  const [before, ...rest] = message.split(STATUS_COMMAND);
  if (rest.length === 0) return message;
  return (
    <>
      {before}
      <code>{STATUS_COMMAND}</code>
      {rest.join(STATUS_COMMAND)}
    </>
  );
}

/**
 * The WSL form's notice when it cannot offer installed distributions.
 *
 * - No distribution installed (#6991): shown in place of the empty
 *   Distribution select, with the command that installs one.
 * - The list could not be read (#8848): the reason, and that a typed name
 *   works too, above the Distribution text field.
 *
 * Both offer a Refresh where this computer can re-detect.
 */
export function WslNoDistributionsNotice({
  onRefresh,
  unreadableMessage,
}: WslNoDistributionsNoticeProps) {
  const unreadable = unreadableMessage !== undefined;
  return (
    <div
      className="settings-form__notice settings-form__notice--warning"
      role="note"
      data-testid={unreadable ? "wsl-list-unreadable-notice" : "wsl-no-distributions-notice"}
    >
      <MEANING_ICONS.warning
        className={MEANING_TONE_CLASS.warning}
        size={ICON_SIZE.sm}
        aria-hidden="true"
      />
      <span className="settings-form__notice-text">
        {unreadable ? (
          withStatusCommand(unreadableMessage)
        ) : (
          <>
            No WSL distributions are installed. Install one with <code>wsl --install</code>
            {onRefresh ? ", then refresh." : "."}
          </>
        )}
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
