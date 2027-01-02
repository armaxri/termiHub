import { Button, Tooltip, TruncatedText } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import { commandIcon } from "@/services/commandIcons";
import { actionTitle } from "@/services/actionLabel";
import { isUnreopenable, reopenTabLabel, useNewestClosedTab } from "@/utils/closedTabStack";
import { reopenLastClosedTab } from "@/utils/reopenTab";

/** The "Reopen closed tab" command's glyph, as the palette and tab menu show it. */
const ReopenIcon = commandIcon("reopen-closed-tab");

/** Props of {@link ReopenClosedTabButton}. */
export interface ReopenClosedTabButtonProps {
  /** The empty panel it stands in; a tab whose own panel is gone opens here. */
  panelId?: string;
}

/**
 * The empty window's and empty panel's way back (#9149): "Reopen “build”",
 * naming the newest closed tab, while there is one that can come back. It
 * runs "Reopen closed tab", so the tab returns to its own panel and place
 * while that panel exists, and otherwise opens in this one.
 */
export function ReopenClosedTabButton({ panelId }: ReopenClosedTabButtonProps) {
  const newest = useNewestClosedTab();
  const setActivePanel = useAppStore((s) => s.setActivePanel);

  if (!newest || isUnreopenable(newest)) return null;
  return (
    <Tooltip content={actionTitle("reopen-closed-tab")} side="bottom">
      <Button
        variant="ghost"
        size="sm"
        className="empty-window__recent-item"
        icon={<ReopenIcon size={ICON_SIZE.sm} />}
        onClick={() => {
          if (panelId !== undefined) setActivePanel(panelId);
          reopenLastClosedTab();
        }}
        data-testid="empty-window-reopen-closed"
      >
        <TruncatedText className="empty-window__recent-name">
          {reopenTabLabel(newest.title)}
        </TruncatedText>
      </Button>
    </Tooltip>
  );
}
