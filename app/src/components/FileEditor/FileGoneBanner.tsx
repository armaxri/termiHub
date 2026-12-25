import { Copy, Save, X } from "lucide-react";

import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";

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
}

/**
 * The banner for an open file that was deleted or moved outside the editor
 * (#8663). The text stays in the editor; the user re-creates the file, saves a
 * copy elsewhere or closes the tab.
 */
export function FileGoneBanner({
  fileName,
  host,
  onRecreate,
  onSaveCopy,
  onClose,
}: FileGoneBannerProps) {
  return (
    <div
      className="file-editor__disk-changed-banner"
      role="status"
      data-testid="file-editor-gone-banner"
    >
      <MEANING_ICONS.warning
        size={ICON_SIZE.sm}
        className={MEANING_TONE_CLASS.warning}
        aria-hidden="true"
        data-icon="warning"
      />
      <span className="file-editor__disk-changed-banner-text">
        {fileName} was deleted or moved{host ? ` on ${host}` : ""}. Your text is still here.
      </span>
      <span className="file-editor__banner-actions">
        <Button
          variant="secondary"
          size="sm"
          icon={<Save size={ICON_SIZE.sm} />}
          onClick={onRecreate}
          title={`Write your text back to ${fileName}, creating the file again`}
          data-testid="file-editor-gone-recreate"
        >
          Save to recreate it
        </Button>
        <Button
          variant="secondary"
          size="sm"
          icon={<Copy size={ICON_SIZE.sm} />}
          onClick={onSaveCopy}
          title="Write your text to another file"
          data-testid="file-editor-gone-save-copy"
        >
          Save a copy…
        </Button>
        <Button
          variant="secondary"
          size="sm"
          icon={<X size={ICON_SIZE.sm} />}
          onClick={onClose}
          title="Close this tab"
          data-testid="file-editor-gone-close"
        >
          Close tab
        </Button>
      </span>
    </div>
  );
}
