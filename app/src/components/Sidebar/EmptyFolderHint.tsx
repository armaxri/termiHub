import { Button } from "@/components/ui";
import { treeRowPaddingLeft } from "./TreeRow";

/** Props for {@link EmptyFolderHint}. */
export interface EmptyFolderHintProps {
  /** Indent level of the folder's children. */
  depth: number;
  /** The empty folder, for the test hook. */
  folderId: string;
  /** Adds a new item to this folder; omit where the list has no such action. */
  onNewConnection?: () => void;
  /** What the folder holds, plural: "connections" (default), "automations". */
  things?: string;
  /** The add action's label; defaults to "New connection". */
  newLabel?: string;
}

/**
 * The one muted line an expanded, empty folder shows (#6842), so an empty
 * folder does not look like a rendering gap and says how to fill it. It is
 * not a tree row: keyboard users reach the same action from the folder's
 * menu, so its button stays out of the roving tab order.
 *
 * Every foldered list shows it (#7907): Connections, agent connections and
 * Automations.
 */
export function EmptyFolderHint({
  depth,
  folderId,
  onNewConnection,
  things = "connections",
  newLabel = "New connection",
}: EmptyFolderHintProps) {
  return (
    <div
      className="connection-tree__empty-hint"
      role="none"
      style={{ paddingLeft: treeRowPaddingLeft(depth) }}
      data-testid={`folder-empty-hint-${folderId}`}
    >
      <span className="connection-tree__empty-hint-text">
        {onNewConnection ? `Empty — drag ${things} here or` : `Empty — drag ${things} here.`}
      </span>
      {onNewConnection && (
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
          {newLabel}
        </Button>
      )}
    </div>
  );
}
