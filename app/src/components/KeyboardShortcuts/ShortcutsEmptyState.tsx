import { Button, EmptyState } from "@/components/ui";
import { noResultsLabel } from "@/utils/searchHighlight";

/** Props of {@link ShortcutsEmptyState}. */
interface ShortcutsEmptyStateProps {
  /** The search that found nothing. */
  query: string;
  /** Empty the search and put the caret back in it. */
  onClearSearch: () => void;
  /** Title when there is no search to clear, e.g. "No changed shortcuts". */
  emptyTitle?: string;
  /** Line under {@link emptyTitle}. */
  emptyDescription?: string;
  "data-testid"?: string;
  clearTestId?: string;
}

/**
 * What every shortcut list shows when its search finds nothing (#6905, #9774):
 * the search in the title and a **Clear search** button. Without a search
 * (a filter such as "Changed only" emptied the list) it says what is empty.
 */
export function ShortcutsEmptyState({
  query,
  onClearSearch,
  emptyTitle,
  emptyDescription,
  "data-testid": testId,
  clearTestId,
}: ShortcutsEmptyStateProps) {
  const searched = query.trim() !== "" || emptyTitle === undefined;
  return (
    <EmptyState
      announce
      title={searched ? noResultsLabel("shortcuts", query) : emptyTitle}
      description={searched ? undefined : emptyDescription}
      action={
        searched ? (
          <Button variant="link" size="sm" onClick={onClearSearch} data-testid={clearTestId}>
            Clear search
          </Button>
        ) : undefined
      }
      data-testid={testId}
    />
  );
}
