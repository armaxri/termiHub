import { RotateCcw } from "lucide-react";

import { Button, PANE_NOTICE_ICON_SIZE } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { formatBytes } from "@/utils/formatters";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";

import { EditorNotice } from "./EditorNotice";
import type { FileLocation } from "./externalChange";

/** Props for {@link LargeReloadNotice}. */
export interface LargeReloadNoticeProps {
  /** The file's new size, in bytes. */
  size: number;
  /** Where the file lives: "on disk" or "on <host>". */
  location: FileLocation;
  /** Load the new contents despite the size. */
  onReload: () => void;
  /** Hide the notice and keep the current text. */
  onDismiss: () => void;
}

/**
 * The notice for a file that grew past the large-file threshold outside the
 * editor, so it was not reloaded automatically: Reload anyway, or dismiss and
 * keep the current text. The shared pane notice in the warning tone (#8665).
 * It shows only while the buffer is clean: with unsaved edits a grown file is
 * the shared conflict instead (#10111). Reload anyway is secondary, since it
 * may freeze the editor.
 */
export function LargeReloadNotice({ size, location, onReload, onDismiss }: LargeReloadNoticeProps) {
  return (
    <EditorNotice
      data-testid="file-editor-large-reload-banner"
      tone="warning"
      variant="large-reload"
      icon={
        <MEANING_ICONS.warning
          size={PANE_NOTICE_ICON_SIZE}
          className={MEANING_TONE_CLASS.warning}
          aria-hidden="true"
          data-icon="warning"
        />
      }
      heading={`This file grew to ${formatBytes(size)} ${location.on}.`}
      subheading="It was not reloaded automatically to avoid freezing the editor."
      announce="polite"
      actions={
        <Button
          variant="secondary"
          size="sm"
          icon={<RotateCcw size={ICON_SIZE.sm} />}
          onClick={onReload}
          tooltip="Load the current contents despite the size"
          data-testid="file-editor-large-reload-anyway"
        >
          Reload anyway
        </Button>
      }
      onDismiss={onDismiss}
      dismissLabel="Dismiss large-file reload notice"
      dismissTestId="file-editor-large-reload-dismiss"
    />
  );
}
