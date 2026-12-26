import { EmptyState, type EmptyStateProps } from "@/components/ui";
import "./EditorStatePane.css";

/** Props for {@link EditorStatePane}: a card {@link EmptyState} without its variant. */
export type EditorStatePaneProps = Omit<EmptyStateProps, "variant">;

/**
 * A full-pane state in place of the file editor (#8665): loading, a file that
 * could not be read, a file too large to open unasked, a binary file. Each is
 * the shared {@link EmptyState} card, centred in the pane, so the editor's
 * states look like every other empty or failed pane, and each offers a way on
 * (at least Close tab), so none is a dead end.
 */
export function EditorStatePane(props: EditorStatePaneProps) {
  return (
    <div className="file-editor__state">
      <EmptyState {...props} variant="card" />
    </div>
  );
}
