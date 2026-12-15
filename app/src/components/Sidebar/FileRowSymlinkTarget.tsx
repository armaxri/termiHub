import React from "react";

import { CutName } from "@/components/ui/TruncatedText";

/**
 * Where a link target's middle cut starts: at its last path segment, so
 * `releases/2026.12.1` narrows to `rel…2026.12.1` and keeps the part that
 * tells two targets apart. A target with no directory part (or ending in a
 * separator) is cut by the shared default instead.
 */
export function symlinkTargetTailStart(target: string): number | undefined {
  const cut = Math.max(target.lastIndexOf("/"), target.lastIndexOf("\\")) + 1;
  return cut > 0 && cut < target.length ? cut : undefined;
}

/**
 * The "→ target" hint after a symlink's name in a file row (#6661). The name
 * has priority: this hint gives up its room first (FileBrowser.css), is cut
 * in its middle, and names the whole target in the shared tooltip when cut.
 */
export function FileRowSymlinkTarget({
  name,
  target,
}: {
  /** The link's own name, for the test hook. */
  name: string;
  /** Where the link points. */
  target: string;
}): React.ReactElement {
  return (
    <span className="file-browser__symlink-target" data-testid={`file-row-target-${name}`}>
      <span className="file-browser__symlink-arrow" aria-hidden="true">
        →
      </span>
      <span className="file-browser__symlink-path">
        <CutName
          text={target}
          tailStart={symlinkTargetTailStart(target)}
          tooltip={`Symbolic link → ${target}`}
        />
      </span>
    </span>
  );
}
