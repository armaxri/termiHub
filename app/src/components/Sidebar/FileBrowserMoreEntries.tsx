import { ListPlus } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import { resolveUiLocale } from "@/utils/locale";
import "./FileBrowserMoreEntries.css";

interface FileBrowserMoreEntriesProps {
  /** The folder the session pane shows. */
  path: string;
  /** How many of its entries the pane shows so far. */
  shownCount: number;
}

/**
 * The notice under a session folder that is larger than one listing (#7747):
 * it says the pane shows only the first entries and offers to load the next
 * page. Renders nothing when the pane shows the whole folder, or when the
 * remaining pages belong to another session or folder than the one shown.
 */
export function FileBrowserMoreEntries({ path, shownCount }: FileBrowserMoreEntriesProps) {
  const more = useAppStore((s) => s.sessionListingMore);
  const sessionId = useAppStore((s) => s.sessionFileBrowserId);
  const loadMore = useAppStore((s) => s.loadMoreSession);
  if (!more || more.sessionId !== sessionId || more.path !== path) return null;

  return (
    <div className="file-browser-more" role="status" data-testid="file-browser-more">
      <span className="file-browser-more__text" data-testid="file-browser-more-text">
        {more.error ??
          `Showing the first ${shownCount.toLocaleString(resolveUiLocale())} entries. More are available.`}
      </span>
      <Button
        variant="secondary"
        size="sm"
        icon={<ListPlus size={ICON_SIZE.sm} />}
        onClick={loadMore}
        disabled={more.loading}
        data-testid="file-browser-load-more"
      >
        {more.loading ? "Loading…" : more.error ? "Retry" : "Load more"}
      </Button>
    </div>
  );
}
