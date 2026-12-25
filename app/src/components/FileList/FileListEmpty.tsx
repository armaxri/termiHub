import type React from "react";
import { Button, EmptyState } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { resolveUiLocale } from "@/utils/locale";

/** One way on from an empty folder (#8805): New file, New folder, Upload, Paste. */
export interface FileListEmptyAction {
  /** The button's words, from the catalog (`files.list.*`). */
  label: string;
  onClick: () => void;
  testId: string;
}

/** Props for {@link FileListEmpty}. */
export interface FileListEmptyProps {
  /**
   * How many entries the hidden-files filter removed from this folder. Above
   * zero, the folder is not empty: it says "Only hidden items here" with Show
   * hidden files instead of "This folder is empty" (#8805).
   */
  hiddenCount?: number;
  /** Turns Show hidden files on (the surface's existing toggle). */
  onShowHidden?: () => void;
  /** What a truly empty folder offers, in order; the surface decides which apply. */
  actions?: FileListEmptyAction[];
  /** Prefix of the test hooks: `<prefix>-empty`, `<prefix>-empty-show-hidden`. */
  testIdPrefix: string;
}

/**
 * What the one file list (#7911) shows when the folder has no rows: the same
 * words and buttons in the File browser and the Transfer panes (#8805).
 *
 * - Every entry is hidden and hidden files are off: "Only hidden items here",
 *   how many, and Show hidden files.
 * - Nothing at all: "This folder is empty" with the surface's ways on.
 *
 * A search that hides every row is not this state: the shared sidebar search
 * shows the one no-results block with Clear search under its field instead
 * (#8572, docs/design-system.md, "Empty and no results"). There is no
 * permanent "Drop files here" line: the drop overlay says it during a drag
 * (#5624).
 */
export function FileListEmpty({
  hiddenCount = 0,
  onShowHidden,
  actions = [],
  testIdPrefix,
}: FileListEmptyProps): React.ReactElement {
  if (hiddenCount > 0) {
    return (
      <EmptyState
        title={t("files.list.hiddenOnly")}
        description={
          hiddenCount === 1
            ? t("files.list.hiddenOnly.count.one")
            : tf("files.list.hiddenOnly.count", {
                count: hiddenCount.toLocaleString(resolveUiLocale()),
              })
        }
        action={
          onShowHidden && (
            <Button
              variant="secondary"
              size="sm"
              onClick={onShowHidden}
              data-testid={`${testIdPrefix}-empty-show-hidden`}
            >
              {t("files.list.showHidden")}
            </Button>
          )
        }
        data-testid={`${testIdPrefix}-empty`}
      />
    );
  }
  return (
    <EmptyState
      title={t("files.list.empty")}
      action={
        actions.length > 0 && (
          <>
            {actions.map((a) => (
              <Button
                key={a.testId}
                variant="secondary"
                size="sm"
                onClick={a.onClick}
                data-testid={a.testId}
              >
                {a.label}
              </Button>
            ))}
          </>
        )
      }
      data-testid={`${testIdPrefix}-empty`}
    />
  );
}
