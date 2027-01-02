/**
 * The file editor's toolbar (#10115): the tab's badges and path, then
 * "Save a copy…" and the save button that fits the file — "Save with sudo…" on
 * the sudo route, otherwise Save (or "Save as…" for an unsaved scratch), off
 * with its reason while the link is down, the text is not UTF-8 or the file is
 * read-only without a sudo route.
 *
 * Shared by the editor and its visual harness, so the captures can't drift
 * from the toolbar the app shows.
 */

import { Copy, FileEdit, Info, Lock, Save, ShieldCheck } from "lucide-react";

import { Badge, Button } from "@/components/ui";
import { Tooltip } from "@/components/ui/Tooltip";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { withActionAccelerator } from "@/services/keybindings";
import { EditorLinkBadge } from "./EditorLinkBadge";
import { EditorFilePath } from "./EditorFilePath";
import { FTP_EDIT_LIMITS } from "./EditorAdvisoryNotice";
import { saveWithSudoTitle, type ReadOnlyRoute } from "./readOnly";
import type { RemoteLink } from "./remoteEditorSafety";

export interface EditorToolbarProps {
  /** The file lives on a remote host: the Remote and link badges show. */
  remote: boolean;
  /** The live state of the session behind a remote tab (#7097). */
  link: RemoteLink;
  /** The host to name in the sudo tooltip; `null` when unknown. */
  host: string | null;
  /** The path to show (already display-safe, #7842). */
  path: string;
  /** The file's base name, for the save tooltip of a deleted file. */
  fileName: string;
  /** The file is read-only for this login: the Read-only badge shows. */
  readOnlyFile: boolean;
  /** The file's permission string, for the Read-only badge's tooltip. */
  permissions?: string | null;
  /** The tab is on an FTP connection: the FTP badge shows. */
  ftp: boolean;
  /** The session is elevated with sudo: the sudo badge shows. */
  elevated: boolean;
  /** An unsaved scratch buffer: the Unsaved badge and "Save as…". */
  unsavedScratch: boolean;
  /** The connection can run commands (kept as a data attribute for tests). */
  execCapable: boolean;
  /** The buffer has unsaved changes; Save is plainly off without any. */
  dirty: boolean;
  /** How a read-only file can still be saved; `null` when it is writable. */
  readOnly: ReadOnlyRoute | null;
  /** The text is not UTF-8, so saving is off to keep its bytes (#8661). */
  encodingReadOnly: boolean;
  /** The file was deleted or moved: saving asks before re-creating it. */
  fileGone: boolean;
  /**
   * Where the file changed while the buffer is dirty ("on disk", "on host"),
   * or `null`: saving asks before overwriting.
   */
  changedOn: string | null;
  /** Offer "Save a copy…" (there is text, and it is not an unsaved scratch). */
  canSaveCopy: boolean;
  onSaveCopy: () => void;
  onSave: () => Promise<void> | undefined;
}

/**
 * Why Save — or "Save with sudo…" on the sudo route (#10119) — is off, or
 * `null` when only an unchanged buffer keeps it off.
 */
export function saveDisabledReason({
  remote,
  link,
  encodingReadOnly,
  readOnly,
}: Pick<EditorToolbarProps, "remote" | "link" | "encodingReadOnly" | "readOnly">): string | null {
  if (remote && link !== "up") {
    return link === "reconnecting"
      ? "Save waits until the connection is back"
      : "Save is unavailable: the connection was lost";
  }
  if (encodingReadOnly) return "This file isn't UTF-8 — saving is off to keep its bytes intact";
  if (readOnly === "copy") return "This file is read-only — use “Save a copy…”";
  return null;
}

export function EditorToolbar(props: EditorToolbarProps) {
  const {
    remote,
    link,
    host,
    path,
    fileName,
    readOnlyFile,
    permissions,
    ftp,
    elevated,
    unsavedScratch,
    execCapable,
    dirty,
    readOnly,
    encodingReadOnly,
    fileGone,
    changedOn,
    canSaveCopy,
    onSaveCopy,
    onSave,
  } = props;
  return (
    <div className="file-editor__toolbar" data-exec-capable={execCapable}>
      <div className="file-editor__path">
        {remote && (
          <Badge
            icon={<MEANING_ICONS.host size={ICON_SIZE.xs} />}
            data-testid="file-editor-remote-badge"
          >
            Remote
          </Badge>
        )}
        {remote && <EditorLinkBadge link={link} />}
        {/* The badges explain themselves in the shared tooltip, focusable so a
            keyboard user reaches it (#9873). */}
        {readOnlyFile && (
          <Tooltip
            side="bottom"
            content={
              permissions
                ? `Read-only (${permissions})`
                : "Read-only — you don't have write access to this file"
            }
          >
            <Badge
              tone="warning"
              icon={<Lock size={ICON_SIZE.xs} />}
              tabIndex={0}
              data-testid="file-editor-readonly-badge"
            >
              Read-only
            </Badge>
          </Tooltip>
        )}
        {ftp && (
          <Tooltip side="bottom" content={FTP_EDIT_LIMITS}>
            <Badge
              tone="info"
              icon={<Info size={ICON_SIZE.xs} />}
              tabIndex={0}
              data-testid="file-editor-ftp-badge"
            >
              FTP
            </Badge>
          </Tooltip>
        )}
        {elevated && (
          <Tooltip
            side="bottom"
            content="Elevated (sudo) edit mode — saves are written with root privileges"
          >
            <Badge
              tone="accent"
              icon={<ShieldCheck size={ICON_SIZE.xs} />}
              tabIndex={0}
              data-testid="file-editor-sudo-badge"
            >
              sudo
            </Badge>
          </Tooltip>
        )}
        {unsavedScratch && (
          <Badge icon={<FileEdit size={ICON_SIZE.xs} />} data-testid="file-editor-scratch-badge">
            Unsaved
          </Badge>
        )}
        <EditorFilePath path={path} />
      </div>
      {canSaveCopy && (
        <Button
          variant="ghost"
          size="sm"
          icon={<Copy size={ICON_SIZE.sm} />}
          onClick={onSaveCopy}
          // A non-UTF-8 file's copy is converted (#10305): the label says so.
          tooltip={
            encodingReadOnly
              ? "Write your current text, unsaved changes included, to another file as UTF-8"
              : "Write your current text, unsaved changes included, to another file"
          }
          data-testid="file-editor-save-copy"
        >
          {encodingReadOnly ? "Save a UTF-8 copy…" : "Save a copy…"}
        </Button>
      )}
      {readOnly === "sudo" ? (
        <Button
          variant="secondary"
          size="sm"
          icon={<ShieldCheck size={ICON_SIZE.sm} />}
          onClick={onSave}
          // Off with Save's own reason while the link is down (#10119): one
          // rule for both save buttons. Nothing to save yet is plainly off.
          disabled={!dirty}
          disabledReason={saveDisabledReason(props)}
          pendingLabel="Saving…"
          errorToast={false}
          tooltip={saveWithSudoTitle(host)}
          data-testid="file-editor-save-with-sudo"
        >
          Save with sudo…
        </Button>
      ) : (
        <Button
          variant="secondary"
          size="sm"
          icon={<Save size={ICON_SIZE.sm} />}
          onClick={onSave}
          // Off with a reason (#9873): it stays focusable and says why in the
          // shared tooltip, which a native title on a disabled button never
          // showed in WebKit. Nothing to save yet is plainly off.
          disabled={!dirty}
          disabledReason={saveDisabledReason(props)}
          pendingLabel="Saving…"
          errorToast={false}
          tooltip={
            fileGone
              ? `${fileName} was deleted or moved — saving asks before re-creating it`
              : changedOn !== null
                ? `This file changed ${changedOn} — saving asks before overwriting`
                : withActionAccelerator(unsavedScratch ? "Save as…" : "Save", "editor-save")
          }
          data-testid="file-editor-save"
        >
          {unsavedScratch ? "Save as…" : "Save"}
        </Button>
      )}
    </div>
  );
}
