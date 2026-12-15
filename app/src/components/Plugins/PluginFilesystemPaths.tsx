import { Eye } from "lucide-react";
import { BreakableToken, Chip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { ResolvedFilesystemPath } from "@/types/plugin";
import { describeFilesystemPath } from "./pluginPresentation";

/** Props for {@link PluginFilesystemPaths}. */
export interface PluginFilesystemPathsProps {
  /** The folders the manifest declares read-write (`filesystemPaths`). */
  paths: readonly string[];
  /** The folders the manifest declares read-only (`filesystemReadPaths`, #7698). */
  readOnlyPaths?: readonly string[];
  /** Where each declared folder resolves on this computer, when known. */
  resolved?: readonly ResolvedFilesystemPath[];
  /** The list's test id; the install dialog's by default. */
  testId?: string;
}

/**
 * The folders a plugin's filesystem permission declares, one per line. A long
 * folder wraps at its separators, its later lines indented under its first
 * (#6392). A folder the plugin may only read carries a "Read-only" chip
 * (#7698). Shared by the install dialog and the plugin detail tab (#6517).
 */
export function PluginFilesystemPaths({
  paths,
  readOnlyPaths = [],
  resolved,
  testId = "plugin-install-filesystem-paths",
}: PluginFilesystemPathsProps) {
  return (
    <ul className="plugin-install__perm-paths" aria-label="Declared folders" data-testid={testId}>
      {paths.map((path) => (
        <li key={`rw:${path}`} data-testid={`${testId}-read-write`}>
          <BreakableToken text={describeFilesystemPath(path, resolved)} />
        </li>
      ))}
      {readOnlyPaths.map((path) => (
        <li key={`ro:${path}`} data-testid={`${testId}-read-only`}>
          <Chip
            label="Read-only"
            icon={<Eye size={ICON_SIZE.xs} />}
            tooltip="The plugin can read files in this folder but not change, create or delete them."
          />{" "}
          <BreakableToken text={describeFilesystemPath(path, resolved)} />
        </li>
      ))}
    </ul>
  );
}
