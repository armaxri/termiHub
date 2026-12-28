import React from "react";
import { TruncatedText } from "@/components/ui/TruncatedText";
import { symlinkTargetTailStart } from "./FileRowSymlinkTarget";
import "./FileBrowser.css";

/**
 * The entry line of the Owner, Permissions and Symlink dialogs (#9919): the
 * entry's full path, cut in its middle so its file name stays visible, and
 * named in full in the shared tooltip when cut, never in a native `title`.
 */
export function FileDialogPath({
  path,
  label,
  className,
  "data-testid": testId,
}: {
  /** The entry's full path. */
  path: string;
  /** A word before the path (the Symlink dialog's "Target:"). */
  label?: string;
  /** The line's own class (its dialog's look). */
  className: string;
  /** Test hook for the line. */
  "data-testid"?: string;
}): React.ReactElement {
  return (
    <p className={`${className} file-dialog-path`} data-testid={testId}>
      {label && <span className="file-dialog-path__label">{label}</span>}
      <TruncatedText tailStart={symlinkTargetTailStart(path)} className="file-dialog-path__path">
        {path}
      </TruncatedText>
    </p>
  );
}
