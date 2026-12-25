import { EmptyState } from "@/components/ui";
import { t } from "@/i18n/catalog";

/**
 * What the one file list (#7911) shows without rows: the folder is empty, or
 * the filter matches nothing. The same words in the File browser and the
 * Transfer panes.
 */
export function FileListEmpty({ filtered }: { filtered: boolean }) {
  return (
    <EmptyState
      announce={filtered}
      title={t(filtered ? "files.list.noMatch" : "files.list.empty")}
    />
  );
}
