import { Button, PaneNotice } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { EditorLoadError } from "@/components/FileEditor/EditorLoadError";
import type { EditorFailure } from "@/components/FileEditor/remoteEditorSafety";
import { quoteName } from "@/utils/joinWords";
import { MEANING_ICONS } from "@/utils/meaningIcons";

/** "Couldn't open “Release night”", or a plain title when the name is unknown. */
function workspaceLoadFailureTitle(name: string | undefined): string {
  return name ? `Couldn't open ${quoteName(name)}` : "Couldn't open the workspace";
}

/** Props for {@link WorkspaceLoadFailure}. */
export interface WorkspaceLoadFailureProps {
  /** The saved workspace's name, when the sidebar list knows it. */
  name: string | undefined;
  /** Why the load failed, one line. */
  reason: string;
  /** Load the workspace again. */
  onRetry: () => void;
  /** Close the editor tab. */
  onClose: () => void;
}

/**
 * The view in place of the workspace editor when the saved workspace could not
 * be loaded (#8958): the same failed-open card the file editor shows (the
 * shared empty-state card in the failure tone), with Retry and Close tab. No
 * form and no Save, so a draft that never came from the stored workspace can
 * never be written over it.
 */
export function WorkspaceLoadFailure({
  name,
  reason,
  onRetry,
  onClose,
}: WorkspaceLoadFailureProps) {
  const failure: EditorFailure = {
    verb: "open",
    title: workspaceLoadFailureTitle(name),
    reason,
    permission: false,
    connectionLost: false,
    hint: null,
  };
  return (
    <div className="workspace-editor" data-testid="workspace-editor">
      <div className="workspace-editor__load-failure" data-testid="workspace-editor-load-error">
        <EditorLoadError failure={failure} onRetry={onRetry} onClose={onClose} />
      </div>
    </div>
  );
}

/** Props for {@link WorkspaceCarriedDraftNotice}. */
export interface WorkspaceCarriedDraftNoticeProps {
  /** The saved workspace's name, when the sidebar list knows it. */
  name: string | undefined;
  /** Why the load failed, one line. */
  reason: string;
  /** Load the workspace again; the carried edits are kept. */
  onRetry: () => void;
}

/**
 * The notice over a draft carried in from another window (#4500) whose saved
 * workspace could not be loaded (#8958): the edits are kept, and Save asks
 * before it replaces the stored workspace.
 */
export function WorkspaceCarriedDraftNotice({
  name,
  reason,
  onRetry,
}: WorkspaceCarriedDraftNoticeProps) {
  return (
    <PaneNotice
      tone="error"
      icon={<MEANING_ICONS.failure aria-hidden="true" />}
      heading={workspaceLoadFailureTitle(name)}
      subheading={`${reason} Your moved edits are kept; saving them replaces the stored workspace.`}
      announce="assertive"
      actions={
        <Button
          variant="primary"
          size="sm"
          icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
          onClick={onRetry}
          data-testid="workspace-editor-load-retry"
        >
          Retry
        </Button>
      }
      data-testid="workspace-editor-load-notice"
    />
  );
}
