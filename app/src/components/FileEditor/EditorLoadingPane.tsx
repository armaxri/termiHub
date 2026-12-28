import { X } from "lucide-react";

import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";

import { EditorStatePane } from "./EditorStatePane";

/** Props for {@link EditorLoadingPane}. */
export interface EditorLoadingPaneProps {
  /** The file's name, as the tab shows it. */
  fileName: string;
  /** Stop reading the file; the open then shows as failed, with Retry. */
  onCancel: () => void;
  /** Close the tab. */
  onClose: () => void;
}

/**
 * The view in place of the editor while the file is read (#8665): the shared
 * loading card, with Cancel and Close tab, so a slow read over a bad link is
 * never a dead end.
 */
export function EditorLoadingPane({ fileName, onCancel, onClose }: EditorLoadingPaneProps) {
  return (
    <EditorStatePane
      data-testid="file-editor-loading"
      loading
      title={`Loading ${fileName}…`}
      action={
        <>
          <Button
            variant="secondary"
            size="sm"
            icon={<MEANING_ICONS.stop size={ICON_SIZE.sm} />}
            onClick={onCancel}
            tooltip="Stop reading the file"
            data-testid="file-editor-loading-cancel"
          >
            Cancel
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<X size={ICON_SIZE.sm} />}
            onClick={onClose}
            data-testid="file-editor-loading-close"
          >
            Close tab
          </Button>
        </>
      }
    />
  );
}
