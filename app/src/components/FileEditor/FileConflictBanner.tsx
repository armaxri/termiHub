import { FileEdit, GitCompareArrows, RotateCcw } from "lucide-react";

import { Button, PANE_NOTICE_ICON_SIZE } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { formatBytes } from "@/utils/formatters";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";

import { EditorNotice } from "./EditorNotice";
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
  /**
   * The file's new size, in bytes, when the change grew it past the large-file
   * threshold (#10111). The subheading then warns that reloading may freeze
   * the editor; the choices stay the same.
   */
  grownSize?: number | null;
  /**
   * Why the server can't be reached, or `null` while it can
   * (`linkDownReason` in remoteEditorSafety, #10302). Compare and Reload read the server, so
   * they are then off with this reason; Keep my changes stays on.
   */
  linkDownReason?: string | null;
}

/**
 * The banner for a file that changed outside the editor while the buffer has
 * unsaved edits (#1620, #8663). It names where the change happened, keeps the
 * edits, and offers Compare, Reload and Keep my changes; Keep my changes is its
 * only dismiss. It is the shared pane notice in the warning tone (#8665). A
 * file that grew past the large-file threshold raises this same banner, with
 * the size in the subheading (#10111).
 */
export function FileConflictBanner({
  location,
  onReload,
  onKeep,
  onCompare,
  grownSize = null,
  linkDownReason = null,
}: FileConflictBannerProps) {
  return (
    <EditorNotice
      tone="warning"
      variant="disk-changed"
      data-testid="file-editor-disk-changed-banner"
      icon={
        <MEANING_ICONS.warning
          size={PANE_NOTICE_ICON_SIZE}
          className={MEANING_TONE_CLASS.warning}
          aria-hidden="true"
          data-icon="warning"
        />
      }
      heading={`This file changed ${location.on} while you have unsaved changes.`}
      subheading={
        grownSize === null
          ? "Your edits are kept and nothing was overwritten."
          : `Your edits are kept and nothing was overwritten. It is now ${formatBytes(grownSize)}; reloading may freeze the editor.`
      }
      announce="polite"
      actions={
        <>
          <Button
            variant="secondary"
            size="sm"
            icon={<GitCompareArrows size={ICON_SIZE.sm} />}
            onClick={onCompare}
            disabledReason={linkDownReason}
            tooltip={`Show your text next to the version ${location.on}`}
            data-testid="file-editor-disk-changed-compare"
          >
            Compare
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<RotateCcw size={ICON_SIZE.sm} />}
            onClick={onReload}
            disabledReason={linkDownReason}
            tooltip={`Load the version ${location.on}. Undo brings your edits back.`}
            data-testid="file-editor-disk-changed-reload"
          >
            {`Reload from ${location.from}`}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<FileEdit size={ICON_SIZE.sm} />}
            onClick={onKeep}
            tooltip={`Keep your edits; your next save writes over the version ${location.on}`}
            data-testid="file-editor-disk-changed-keep"
          >
            Keep my changes
          </Button>
        </>
      }
    />
  );
}
