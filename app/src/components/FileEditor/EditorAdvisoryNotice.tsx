import { Copy, Info, Lock } from "lucide-react";

import { Button, PANE_NOTICE_ICON_SIZE } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";

import { EditorNotice } from "./EditorNotice";
import { readOnlyNotice, type ReadOnlyRoute } from "./readOnly";

/**
 * FTP editing limits, shown as the FTP badge tooltip and — while the
 * server has not told us whether the file is writable — as a dismissible note.
 * Mirrored in the user docs (`docs/user-guide.md`, "Built-in Editor").
 */
export const FTP_EDIT_LIMITS =
  "FTP saves re-upload the whole file and are not atomic — an interrupted save can leave a truncated file on the server. There is no elevated (sudo) save over FTP.";

/** The advisory the editor shows above the buffer, at most one at a time (#8665). */
export type EditorAdvisory =
  /** The text is not UTF-8 (#8661): open read-only so its bytes stay intact. */
  | { kind: "encoding"; encoding: string }
  /** The file is read-only for the user (#8664); `route` says how to keep the changes. */
  | { kind: "read-only"; route: ReadOnlyRoute; remote: boolean; host: string | null }
  /** The FTP server did not report whether the file is writable. */
  | { kind: "ftp" }
  /** The file mixes LF and CRLF; a save writes every ending as `writesAs`. */
  | { kind: "line-endings"; writesAs: "LF" | "CRLF" };

/** Props for {@link EditorAdvisoryNotice}. */
export interface EditorAdvisoryNoticeProps {
  advisory: EditorAdvisory;
  /** Hide the notice; the encoding notice cannot be dismissed. */
  onDismiss: () => void;
  /**
   * Open Save a copy (#10305): the encoding notice's one action, the way to
   * keep edits to a non-UTF-8 file. Absent while no copy can be written.
   */
  onSaveCopy?: () => void;
}

/**
 * One advisory above the file editor's buffer (#8665), on the shared pane
 * notice: the encoding, read-only (sudo or Save a copy), FTP and line-ending
 * notes. The editor shows the most important one; the next shows once it is
 * dismissed, so advisories never stack into a wall.
 */
export function EditorAdvisoryNotice({
  advisory,
  onDismiss,
  onSaveCopy,
}: EditorAdvisoryNoticeProps) {
  switch (advisory.kind) {
    case "encoding":
      return (
        <EditorNotice
          data-testid="file-editor-encoding-banner"
          tone="warning"
          variant="encoding"
          icon={<Lock size={PANE_NOTICE_ICON_SIZE} />}
          heading={`This file isn't UTF-8 (it reads as ${advisory.encoding}).`}
          subheading={
            onSaveCopy
              ? "It's open read-only so its bytes stay intact. To keep your edits, save a UTF-8 copy."
              : "It's open read-only so its bytes stay intact."
          }
          announce="polite"
          actions={
            onSaveCopy && (
              <Button
                variant="primary"
                size="sm"
                icon={<Copy size={ICON_SIZE.sm} />}
                onClick={onSaveCopy}
                tooltip={`Write your text to a new file as UTF-8; the original stays in ${advisory.encoding}`}
                data-testid="file-editor-encoding-save-copy"
              >
                Save a UTF-8 copy…
              </Button>
            )
          }
        />
      );
    case "read-only": {
      const text = readOnlyNotice(advisory.route, advisory);
      return (
        <EditorNotice
          data-testid="file-editor-readonly-banner"
          tone="warning"
          variant="read-only"
          cause={advisory.route}
          icon={<Lock size={PANE_NOTICE_ICON_SIZE} />}
          heading={text.heading}
          subheading={text.detail}
          announce="polite"
          onDismiss={onDismiss}
          dismissLabel="Dismiss read-only notice"
          dismissTestId="file-editor-readonly-banner-dismiss"
        />
      );
    }
    case "ftp":
      return (
        <EditorNotice
          data-testid="file-editor-ftp-note"
          tone="neutral"
          variant="ftp"
          icon={<Info size={PANE_NOTICE_ICON_SIZE} />}
          heading="A save may be rejected."
          subheading={`The FTP server didn't report whether you can write to this file. ${FTP_EDIT_LIMITS}`}
          announce="polite"
          onDismiss={onDismiss}
          dismissLabel="Dismiss FTP editing note"
          dismissTestId="file-editor-ftp-note-dismiss"
        />
      );
    case "line-endings":
      return (
        <EditorNotice
          data-testid="file-editor-eol-banner"
          tone="neutral"
          iconTone="warning"
          variant="line-endings"
          icon={
            <MEANING_ICONS.warning
              size={PANE_NOTICE_ICON_SIZE}
              className={MEANING_TONE_CLASS.warning}
              data-icon="warning"
            />
          }
          heading="This file mixes LF and CRLF line endings."
          subheading={`Nothing changes until you edit it; once you do, saving writes every line ending as ${advisory.writesAs}.`}
          announce="polite"
          onDismiss={onDismiss}
          dismissLabel="Dismiss line-ending notice"
          dismissTestId="file-editor-eol-banner-dismiss"
        />
      );
  }
}
