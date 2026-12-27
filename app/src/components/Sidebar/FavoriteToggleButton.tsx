import { Star } from "lucide-react";
import { Button, Tooltip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { rowActionsClassName } from "@/components/ui/rowState";
import { favoriteToggleLabel } from "@/utils/connectionFavorites";

/** Props of {@link FavoriteToggleButton}. */
export interface FavoriteToggleButtonProps {
  /** Whether the row's connection is starred. */
  starred: boolean;
  /** Star or unstar it. */
  onToggle: () => void;
  /** `data-testid` of the button. */
  testId: string;
  /**
   * Shown at rest too, not only with the row's other actions: a starred row
   * in the Saved and agent trees says it is a favorite (favorites-1, #7524).
   */
  pinned?: boolean;
}

/**
 * The star a connection row reveals with its other actions (#7230, #7915): filled while the
 * connection is a favorite. Pointer-only, like the row's "…": it stands
 * beside the row's tree item, and a tree owns only its tree items (#9354), so
 * it is out of the tab order and hidden from assistive tech. The keyboard
 * reaches the same action through the row's menu (Shift+F10), whose "Add to
 * favorites" or "Remove from favorites" also says whether the row is starred,
 * and the command palette.
 */
export function FavoriteToggleButton({
  starred,
  onToggle,
  testId,
  pinned = false,
}: FavoriteToggleButtonProps) {
  const label = favoriteToggleLabel(starred);
  return (
    <span
      className={`connection-tree__favorite-toggle ${rowActionsClassName({ pinned })}${
        starred ? " connection-tree__favorite-toggle--starred" : ""
      }`}
    >
      <Tooltip content={label} side="top">
        <Button
          variant="ghost"
          size="xs"
          iconOnly
          icon={<Star size={ICON_SIZE.xs} fill={starred ? "currentColor" : "none"} />}
          aria-label={label}
          aria-pressed={starred}
          aria-hidden="true"
          tabIndex={-1}
          data-testid={testId}
          data-starred={starred || undefined}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        />
      </Tooltip>
    </span>
  );
}
