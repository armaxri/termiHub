import { useEffect, useState } from "react";
import { sessionFileCapabilities, sessionHasExecCapability } from "@/services/api";
import type { FileAttributeOps } from "@/types/generated/FileAttributeOps";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";

/** No attribute op offered — before the capability probe resolves, or on error. */
const NO_ATTRIBUTE_OPS: FileAttributeOps = {
  permissions: false,
  owner: false,
  symlink: false,
};

/**
 * Which attribute ops (chmod / chown / symlink) `sessionId`'s file browser
 * performs (#4353), from the `session_file_capabilities` probe. All off
 * without a session, until the probe resolves, and when it rejects, so no
 * action is offered that would fail. The sidebar File browser and the
 * transfer view's remote pane (#9610) both ask through this hook.
 */
export function useSessionAttributeOps(sessionId: string | null): FileAttributeOps {
  const [attributeOps, setAttributeOps] = useState<FileAttributeOps>(NO_ATTRIBUTE_OPS);
  useEffect(() => {
    setAttributeOps(NO_ATTRIBUTE_OPS);
    if (!sessionId) return;
    let cancelled = false;
    sessionFileCapabilities(sessionId)
      .then((ops) => {
        // A missing reply (e.g. an older backend) offers nothing.
        if (!cancelled) setAttributeOps(ops ?? NO_ATTRIBUTE_OPS);
      })
      .catch((err) => {
        if (cancelled) return;
        setAttributeOps(NO_ATTRIBUTE_OPS);
        frontendLog(
          "session_file_browser",
          `session ${sessionId} file capabilities unavailable: ${errorMessage(err)}`
        );
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);
  return attributeOps;
}

/**
 * Whether `sessionId`'s backend is SFTP-backed (#2421): the
 * `session_has_exec_capability` probe resolves only for one. It gates the
 * SFTP-only features, VS Code remote open and the direct remote-copy stream.
 * `false` without a session and until the probe resolves.
 */
export function useSessionSftpCapable(sessionId: string | null): boolean {
  const [sftpCapable, setSftpCapable] = useState(false);
  useEffect(() => {
    setSftpCapable(false);
    if (!sessionId) return;
    let cancelled = false;
    sessionHasExecCapability(sessionId)
      .then(() => {
        if (cancelled) return;
        // Resolved → the session is SFTP-backed; enable the dedicated channel.
        setSftpCapable(true);
        frontendLog("session_file_browser", `session ${sessionId} is SFTP-backed`);
      })
      .catch((err) => {
        if (cancelled) return;
        // Rejected → byte-based backend; keep the read/write fallback.
        setSftpCapable(false);
        frontendLog(
          "session_file_browser",
          `session ${sessionId} is not SFTP-backed; byte-based transfers: ${errorMessage(err)}`
        );
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);
  return sftpCapable;
}

/**
 * Whether a file menu offers the VS Code rows ("Open in VS Code", "Open folder
 * in VS Code"): once VS Code is installed, for an entry on this computer
 * always, for a remote entry only on an SFTP-backed session
 * ({@link useSessionSftpCapable}), the one backend that can open it (#2421).
 * The sidebar File browser and the transfer view's remote pane share this one
 * rule (#9647), so no menu offers a row that does nothing.
 */
export function offersVscodeRows(
  vscodeInstalled: boolean,
  local: boolean,
  sftpCapable: boolean
): boolean {
  return vscodeInstalled && (local || sftpCapable);
}
