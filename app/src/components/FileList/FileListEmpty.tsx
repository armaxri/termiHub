import { EmptyState } from "@/components/ui";
import { t } from "@/i18n/catalog";

/**
 * What the one file list (#7911) shows when the folder has no rows: the same
 * words in the File browser and the Transfer panes. A filter that hides every
 * row is not this state: the shared sidebar search shows the one no-results
 * block under its field instead (#8572, docs/design-system.md, "Empty and no
 * results").
 */
export function FileListEmpty() {
  return <EmptyState title={t("files.list.empty")} />;
}
