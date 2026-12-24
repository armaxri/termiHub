import { Plus } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useHostQueryActions } from "@/hooks/useQuickConnect";
import { t, tf } from "@/i18n/catalog";
import { MEANING_ICONS } from "@/utils/meaningIcons";

/** Props of {@link HostQueryNoResultsActions}. */
export interface HostQueryNoResultsActionsProps {
  /** The Connections search that matched nothing. */
  query: string;
}

/**
 * The Connections search's ways on when it names a host it has not saved
 * (#8467): "Connect to <host>", the quick connect Recent and the palette
 * offer, and "Save as new connection…", the editor filled in with host, user
 * and port. Renders nothing when the search does not read as a host.
 */
export function HostQueryNoResultsActions({ query }: HostQueryNoResultsActionsProps) {
  const { hostQuery, connect, saveAsNew } = useHostQueryActions(query);
  if (!hostQuery) return null;
  return (
    <>
      <Button
        variant="primary"
        size="sm"
        icon={<MEANING_ICONS.connect size={ICON_SIZE.sm} aria-hidden="true" />}
        onClick={connect}
        data-testid="connections-filter-empty-connect"
      >
        {tf("sidebar.noResults.connectTo", { target: query.trim() })}
      </Button>
      <Button
        variant="secondary"
        size="sm"
        icon={<Plus size={ICON_SIZE.sm} aria-hidden="true" />}
        onClick={saveAsNew}
        data-testid="connections-filter-empty-save"
      >
        {t("sidebar.noResults.saveAsNew")}
      </Button>
    </>
  );
}
