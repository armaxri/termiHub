import { PaneNotice, type PaneNoticeProps } from "@/components/ui";

/** Props for {@link EditorNotice}: a {@link PaneNotice} without its placement. */
export type EditorNoticeProps = Omit<PaneNoticeProps, "placement">;

/**
 * One notice above the file editor's buffer (#8665): the shared
 * {@link PaneNotice}, stacked in the editor's column under its toolbar, so the
 * editor's notices (connection, changed on disk, deleted or moved, grew too
 * large, save error, read-only, FTP, encoding, line endings) share one look
 * with the terminal's and the network tools' notices by construction. The
 * notice never takes focus: the user may be typing in the buffer. Each notice's
 * live region carries its own test id (`<test id>-live`), since several can
 * show at once.
 */
export function EditorNotice(props: EditorNoticeProps) {
  const testId = props["data-testid"];
  return (
    <PaneNotice
      autoFocusPrimaryAction={false}
      liveTestId={testId ? `${testId}-live` : undefined}
      {...props}
      placement="stacked"
    />
  );
}
