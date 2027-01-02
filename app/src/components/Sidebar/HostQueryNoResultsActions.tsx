import { Plus } from "lucide-react";
import { Button, TruncatedText } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useHostQueryActions } from "@/hooks/useQuickConnect";
import { t } from "@/i18n/catalog";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { MIDDLE_TRUNCATION_TAIL_CHARS } from "@/utils/middleTruncation";
import "./HostQueryNoResultsActions.css";

/** Props of {@link HostQueryActionButtons}. */
export interface HostQueryActionButtonsProps {
  /** The search that names the host. */
  query: string;
  /** Connect to it once, unsaved. */
  onConnect: () => void;
  /** Open the connection editor with its host, user and port filled in. */
  onSaveAsNew: () => void;
  /** The buttons' test ids: `<prefix>-connect` and `<prefix>-save`. */
  testIdPrefix: string;
}

/**
 * The one pair of ways on for a search that names a host it has not saved
 * (#8467, #10100): "Connect to <host>" first, the quick connect Recent offers,
 * then "Save as new connection…", the editor filled in with host, user and
 * port. The Connections search and the command palette both render it, so the
 * two never answer the same host differently.
 */
export function HostQueryActionButtons({
  query,
  onConnect,
  onSaveAsNew,
  testIdPrefix,
}: HostQueryActionButtonsProps) {
  const [before, after = ""] = t("sidebar.noResults.connectTo").split("{target}");
  return (
    <>
      <Button
        variant="primary"
        size="sm"
        icon={<MEANING_ICONS.connect size={ICON_SIZE.sm} aria-hidden="true" />}
        onClick={onConnect}
        className="host-query-actions__connect"
        data-testid={`${testIdPrefix}-connect`}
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
        onClick={onSaveAsNew}
        data-testid={`${testIdPrefix}-save`}
      >
        {t("sidebar.noResults.saveAsNew")}
      </Button>
    </>
  );
}

/** Props of {@link HostQueryNoResultsActions}. */
export interface HostQueryNoResultsActionsProps {
  /** The Connections search that matched nothing. */
  query: string;
}

/**
 * The Connections search's ways on when it names a host it has not saved
 * (#8467): {@link HostQueryActionButtons}. Renders nothing when the search
 * does not read as a host.
 */
export function HostQueryNoResultsActions({ query }: HostQueryNoResultsActionsProps) {
  const { hostQuery, connect, saveAsNew } = useHostQueryActions(query);
  if (!hostQuery) return null;
  return (
    <HostQueryActionButtons
      query={query}
      onConnect={connect}
      onSaveAsNew={saveAsNew}
      testIdPrefix="connections-filter-empty"
    />
  );
}
