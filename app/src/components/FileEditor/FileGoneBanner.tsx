import { Copy, Save, X } from "lucide-react";

import { Button, PANE_NOTICE_ICON_SIZE } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";

import { EditorNotice } from "./EditorNotice";

/** Props for {@link FileGoneBanner}. */
export interface FileGoneBannerProps {
  /** The open file's name. */
  fileName: string;
  /** The host a remote file lived on, or `null` for a local file. */
  host: string | null;
  /** Write the buffer back to the file's path. */
  onRecreate: () => void;
  /** Write the buffer to another file. */
  onSaveCopy: () => void;
  /** Close the tab (asks first when there are unsaved edits). */
  onClose: () => void;
  /**
   * Why the server can't be reached, or `null` while it can
   * (`linkDownReason` in remoteEditorSafety, #10302). Save to recreate it is then off with
   * this reason and drops to secondary, so the link banner keeps the only
   * primary action; Save a copy… (to this computer) and Close tab stay on.
   */
  linkDownReason?: string | null;
}

/**
 * The banner for an open file that was deleted or moved outside the editor
 * (#8663). The text stays in the editor; the user re-creates the file, saves a
 * copy elsewhere or closes the tab. It is the shared pane notice in the
 * warning tone (#8665).
 */
export function FileGoneBanner({
  fileName,
  host,
  onRecreate,
  onSaveCopy,
  onClose,
  linkDownReason = null,
}: FileGoneBannerProps) {
  return (
    <EditorNotice
      tone="warning"
      variant="gone"
      data-testid="file-editor-gone-banner"
      icon={
        <MEANING_ICONS.warning
          size={PANE_NOTICE_ICON_SIZE}
          className={MEANING_TONE_CLASS.warning}
          aria-hidden="true"
          data-icon="warning"
        />
      }
      heading={`${fileName} was deleted or moved${host ? ` on ${host}` : ""}.`}
      subheading="Your text is still here."
      announce="polite"
      actions={
        <>
          <Button
            variant={linkDownReason ? "secondary" : "primary"}
            size="sm"
            icon={<Save size={ICON_SIZE.sm} />}
            onClick={onRecreate}
            disabledReason={linkDownReason}
            tooltip={`Write your text back to ${fileName}, creating the file again`}
            data-testid="file-editor-gone-recreate"
          >
            Save to recreate it
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<Copy size={ICON_SIZE.sm} />}
            onClick={onSaveCopy}
            data-testid="file-editor-gone-save-copy"
          >
            Save a copy…
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<X size={ICON_SIZE.sm} />}
            onClick={onClose}
            data-testid="file-editor-gone-close"
          >
            Close tab
          </Button>
        </>
      }
    />
  );
}
