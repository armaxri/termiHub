import { Plus } from "lucide-react";
import { Button, TruncatedText } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useHostQueryActions } from "@/hooks/useQuickConnect";
import { t } from "@/i18n/catalog";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { MIDDLE_TRUNCATION_TAIL_CHARS } from "@/utils/middleTruncation";
import "./HostQueryNoResultsActions.css";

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
  const [before, after = ""] = t("sidebar.noResults.connectTo").split("{target}");
  return (
    <>
      <Button
        variant="primary"
        size="sm"
        icon={<MEANING_ICONS.connect size={ICON_SIZE.sm} aria-hidden="true" />}
        onClick={connect}
        className="host-query-actions__connect"
        data-testid="connections-filter-empty-connect"
      >
        {/* The words stay; a long host is cut in its middle, as the message
            above cuts it, so its domain stays (#9022). A cut host names
            itself in full in the shared tooltip. */}
        <span className="host-query-actions__label">
          {before}
          <TruncatedText keepEnd={MIDDLE_TRUNCATION_TAIL_CHARS}>{query.trim()}</TruncatedText>
          {after}
        </span>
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
