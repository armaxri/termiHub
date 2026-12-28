import { LockOpen } from "lucide-react";
import { t } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { Tooltip } from "@/components/ui/Tooltip";
import "./UnencryptedBadge.css";

interface UnencryptedBadgeProps {
  /** Test id of the badge element. */
  "data-testid"?: string;
  /** Extra class for placement in its host (tab strip, status bar). */
  className?: string;
  /**
   * Icon-only marker (#5827): the open lock alone, named "Unencrypted" for
   * assistive tech and in its tooltip (the shared `Tooltip`, #9751). Used in
   * the tab strip, where the text badge took the room the connection name
   * needs.
   */
  compact?: boolean;
}

/**
 * The "Unencrypted" state badge (#5749) shown on telnet tabs and in the
 * status-bar telnet chip: telnet sends everything, passwords included, in
 * clear text. Primary text on the warning tint with a warning border, so the
 * label meets 4.5:1 in every theme while the tint carries the warning cue
 * (#5740). The `compact` form is the icon alone (#5827), explained by the
 * shared tooltip. The text form carries no tooltip of its own: the status-bar
 * chip around it says the same in its tooltip, and a native title there
 * showed a second box over it (#9751).
 */
export function UnencryptedBadge({ className, compact = false, ...rest }: UnencryptedBadgeProps) {
  const label = t("session.unencrypted.badge");
  const classes = `unencrypted-badge${compact ? " unencrypted-badge--compact" : ""}${
    className ? ` ${className}` : ""
  }`;
  if (compact) {
    return (
      <Tooltip content={`${label}: ${t("session.unencrypted.tooltip")}`} side="bottom">
        <span className={classes} role="img" aria-label={label} data-testid={rest["data-testid"]}>
          <LockOpen size={ICON_SIZE.xs} aria-hidden />
        </span>
      </Tooltip>
    );
  }
  return (
    <span className={classes} data-testid={rest["data-testid"]}>
      <LockOpen size={ICON_SIZE.xs} aria-hidden />
      {label}
    </span>
  );
}
