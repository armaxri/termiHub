import { FileEdit, GitCompareArrows, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";

import type { FileLocation } from "./externalChange";

/** Props for {@link FileConflictBanner}. */
export interface FileConflictBannerProps {
  /** Where the file lives: "on disk" or "on <host>". */
  location: FileLocation;
  /** Load the other version (one undoable edit). */
  onReload: () => void;
  /** Keep the edits and dismiss the banner; the next Save writes over the change. */
  onKeep: () => void;
  /** Show your text against the other version. */
  onCompare: () => void;
}

/**
 * The banner for a file that changed outside the editor while the buffer has
 * unsaved edits (#1620, #8663). It names where the change happened, keeps the
 * edits, and offers Compare, Reload and Keep my changes; Keep my changes is its
 * only dismiss.
 */
export function FileConflictBanner({
  location,
  onReload,
  onKeep,
  onCompare,
}: FileConflictBannerProps) {
  return (
    <div
      className="file-editor__disk-changed-banner"
      role="status"
      data-testid="file-editor-disk-changed-banner"
    >
      <MEANING_ICONS.warning
        size={ICON_SIZE.sm}
        className={MEANING_TONE_CLASS.warning}
        aria-hidden="true"
        data-icon="warning"
      />
      <span className="file-editor__disk-changed-banner-text">
        This file changed {location.on} while you have unsaved changes. Your edits are kept and
        nothing was overwritten.
      </span>
      <span className="file-editor__banner-actions">
        <Button
          variant="secondary"
          size="sm"
          icon={<GitCompareArrows size={ICON_SIZE.sm} />}
          onClick={onCompare}
          title={`Show your text next to the version ${location.on}`}
          data-testid="file-editor-disk-changed-compare"
        >
          Compare
        </Button>
        <Button
          variant="secondary"
          size="sm"
          icon={<RotateCcw size={ICON_SIZE.sm} />}
          onClick={onReload}
          title={`Load the version ${location.on}. Undo brings your edits back.`}
          data-testid="file-editor-disk-changed-reload"
        >
          {`Reload from ${location.from}`}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          icon={<FileEdit size={ICON_SIZE.sm} />}
          onClick={onKeep}
          title={`Keep your edits; your next save writes over the version ${location.on}`}
          data-testid="file-editor-disk-changed-keep"
        >
          Keep my changes
        </Button>
      </span>
    </div>
  );
}
