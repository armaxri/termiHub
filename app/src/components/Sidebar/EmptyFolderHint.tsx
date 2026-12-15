import { Button } from "@/components/ui";
import { treeRowPaddingLeft } from "./TreeRow";

/** Props for {@link EmptyFolderHint}. */
export interface EmptyFolderHintProps {
  /** Indent level of the folder's children. */
  depth: number;
  /** The empty folder, for the test hook. */
  folderId: string;
  /** Opens the new-connection editor for this folder. */
  onNewConnection: () => void;
}

/**
 * The one muted line an expanded, empty folder shows (#6842), so an empty
 * folder does not look like a rendering gap and says how to fill it. It is
 * not a tree row: keyboard users reach the same action from the folder's
 * menu, so its button stays out of the roving tab order.
 */
export function EmptyFolderHint({ depth, folderId, onNewConnection }: EmptyFolderHintProps) {
  return (
    <div
      className="connection-tree__empty-hint"
      role="none"
      style={{ paddingLeft: treeRowPaddingLeft(depth) }}
      data-testid={`folder-empty-hint-${folderId}`}
    >
      <span className="connection-tree__empty-hint-text">Empty — drag connections here or</span>
      <Button
        variant="link"
        size="sm"
        tabIndex={-1}
        className="connection-tree__empty-hint-action"
        onClick={(e) => {
          // The tree's click-on-empty handler must not also clear the selection.
          e.stopPropagation();
          onNewConnection();
        }}
        data-testid={`folder-empty-hint-new-${folderId}`}
      >
        New connection
      </Button>
    </div>
  );
}
