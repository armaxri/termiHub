import { useState } from "react";
import { FolderSearch, KeyRound } from "lucide-react";
import { Button, InlineStatus, TruncatedText } from "@/components/ui";
import { pathTailStart } from "@/components/Sidebar/agentSetupPathCut";
import type { MobaxtermSession } from "@/types/connection";
import { locateImportKeyFiles } from "@/services/api";
import { open as openFileDialog } from "@/services/nativeDialog";
import {
  applyLocatedKeyFiles,
  commonKeyFolder,
  missingKeyFiles,
  sessionsMissingKeys,
} from "@/services/importLocalPaths";
import { ICON_SIZE } from "@/components/ui/iconSize";

interface MissingKeyFilesFixProps {
  /** The importable preview sessions. */
  sessions: MobaxtermSession[];
  /** Swap in the sessions whose key files were re-pointed. */
  onSessionsChange: (updated: MobaxtermSession[]) => void;
  /** Prefix of the test ids, shared with the session list. */
  testIdPrefix: string;
}

type Status = { kind: "success" | "info" | "error"; message: string } | null;

/** A readable message from a rejected backend call. */
function describeError(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

/**
 * One fix above the import preview for key files that are not on this
 * computer (#7196): "N sessions use key files from a folder that isn't on
 * this computer:" over that folder, then "Look for them in…". The picked folder re-points every
 * missing key file whose file name exists there, in one go. Hidden when no
 * session misses a key file; importing stays possible either way.
 */
export function MissingKeyFilesFix({
  sessions,
  onSessionsChange,
  testIdPrefix,
}: MissingKeyFilesFixProps) {
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);

  const paths = missingKeyFiles(sessions);
  if (paths.length === 0 && !status) return null;

  const handleLook = async () => {
    const folder = await openFileDialog({ directory: true, multiple: false });
    if (typeof folder !== "string") return;
    setBusy(true);
    try {
      const located = await locateImportKeyFiles(folder, paths);
      const updated = applyLocatedKeyFiles(sessions, located);
      if (updated.length > 0) onSessionsChange(updated);
      const n = located.length;
      setStatus(
        n === 0
          ? { kind: "info", message: `No key files with those names in ${folder}.` }
          : {
              kind: "success",
              message: `Found ${n} key ${n === 1 ? "file" : "files"} in ${folder}.`,
            }
      );
    } catch (err) {
      setStatus({ kind: "error", message: describeError(err) });
    } finally {
      setBusy(false);
    }
  };

  const count = sessionsMissingKeys(sessions);
  const folder = commonKeyFolder(paths);
  const subject = `${count} ${count === 1 ? "session uses" : "sessions use"}`;
  // The folder goes on its own line, cut in its middle like the source path
  // above it, with the full path in its tooltip (#7622): printed whole in the
  // sentence it wrapped mid-word over several lines.
  const text = folder
    ? `${subject} key files from a folder that isn't on this computer:`
    : `${subject} key files that aren't on this computer.`;

  return (
    <div className="mobaxterm-import__missing-keys" data-testid={`${testIdPrefix}-missing-keys`}>
      {paths.length > 0 && (
        <div className="mobaxterm-import__missing-keys-row">
          <KeyRound size={ICON_SIZE.sm} aria-hidden className="mobaxterm-import__missing-icon" />
          <span className="mobaxterm-import__missing-keys-text">
            <span>{text}</span>
            {folder && (
              <span
                className="mobaxterm-import__missing-keys-folder"
                data-testid={`${testIdPrefix}-missing-keys-folder`}
              >
                <TruncatedText tailStart={pathTailStart(folder)} tooltip={folder}>
                  {folder}
                </TruncatedText>
              </span>
            )}
          </span>
          <Button
            variant="secondary"
            size="sm"
            icon={<FolderSearch size={ICON_SIZE.sm} aria-hidden />}
            onClick={handleLook}
            disabled={busy}
            data-testid={`${testIdPrefix}-look-for-keys`}
          >
            Look for them in…
          </Button>
        </div>
      )}
      {status && (
        <InlineStatus
          kind={status.kind}
          message={status.message}
          testId={`${testIdPrefix}-look-for-keys-status`}
        />
      )}
    </div>
  );
}
