import { ListPlus } from "lucide-react";
import { Button, InlineStatus } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { tf, t } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import type { SessionListingMore } from "@/store/slices/fileBrowsersSlice";
import { resolveUiLocale } from "@/utils/locale";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import "./FileBrowserMoreEntries.css";

/** What the pane shows of a folder it holds only in part. */
export interface FileBrowserListingCounts {
  /** Entries loaded so far, hidden ones included. */
  loaded: number;
  /** Loaded entries the hidden-file setting hides. */
  hidden: number;
  /** The typed filter, empty when none. */
  filterQuery: string;
  /** Rows the filter keeps (all visible rows when no filter is typed). */
  matches: number;
}

interface FileBrowserMoreEntriesProps {
  /** The folder the session pane shows. */
  path: string;
  /** What the pane shows of it so far. */
  counts: FileBrowserListingCounts;
}

/** A count formatted for the UI locale. */
function formatCount(n: number): string {
  return n.toLocaleString(resolveUiLocale());
}

/**
 * The remaining pages of the session folder at `path`, or `null` when the
 * pane shows the whole folder, or when the pages belong to another session or
 * folder (#7747). Filter, sort and count use it to say the listing is partial.
 */
export function useSessionListingMore(path: string): SessionListingMore | null {
  const more = useAppStore((s) => s.sessionListingMore);
  const sessionId = useAppStore((s) => s.sessionFileBrowserId);
  if (!more || more.sessionId !== sessionId || more.path !== path) return null;
  return more;
}

/**
 * The notice line for a partial listing (#7822): with a filter typed it counts
 * the matches in the loaded entries; otherwise it counts what was loaded and
 * how many of those the hidden-file setting hides. Either way it says that
 * sort and filter cover only the loaded entries.
 */
export function partialListingNotice(counts: FileBrowserListingCounts): string {
  const count = formatCount(counts.loaded);
  let head: string;
  if (counts.filterQuery) {
    head =
      counts.matches === 1
        ? tf("files.paged.matches.one", { count })
        : tf("files.paged.matches", { matches: formatCount(counts.matches), count });
  } else if (counts.hidden > 0) {
    head = tf("files.paged.loadedHidden", { count, hidden: formatCount(counts.hidden) });
  } else {
    head = tf("files.paged.loaded", { count });
  }
  return `${head} ${t("files.paged.partialOrder")}`;
}

/**
 * The "Load more" button, also offered by the filter's empty state (#7822).
 * After a failed page it is Retry, and draws the app's retry glyph (#8319).
 */
export function FileBrowserLoadMoreButton({
  more,
  testId = "file-browser-load-more",
}: {
  more: SessionListingMore;
  testId?: string;
}) {
  const loadMore = useAppStore((s) => s.loadMoreSession);
  const Glyph = more.error && !more.loading ? MEANING_ICONS.retry : ListPlus;
  return (
    <Button
      variant="secondary"
      size="sm"
      icon={<Glyph size={ICON_SIZE.sm} aria-hidden="true" />}
      onClick={loadMore}
      disabled={more.loading}
      data-testid={testId}
    >
      {more.loading
        ? t("files.paged.loading")
        : more.error
          ? t("files.paged.retry")
          : t("files.paged.loadMore")}
    </Button>
  );
}

/**
 * The notice under a session folder that is larger than one listing (#7747):
 * it says the pane shows only the first entries, that sort and filter cover
 * only those (#7822), and offers to load the next page. A failed page shows as
 * an error alert with Retry. Renders nothing when the pane shows the whole
 * folder, or when the remaining pages belong to another session or folder.
 */
export function FileBrowserMoreEntries({ path, counts }: FileBrowserMoreEntriesProps) {
  const more = useSessionListingMore(path);
  if (!more) return null;

  return (
    <div
      className="file-browser-more"
      data-state={more.error ? "error" : "partial"}
      data-testid="file-browser-more"
    >
      {more.error ? (
        <InlineStatus
          kind="error"
          role="alert"
          message={more.error}
          testId="file-browser-more-text"
        />
      ) : (
        <span
          className="file-browser-more__text"
          role="status"
          data-testid="file-browser-more-text"
        >
          {partialListingNotice(counts)}
        </span>
      )}
      <FileBrowserLoadMoreButton more={more} />
    </div>
  );
}
