import { BreakableToken } from "@/components/ui";
import type { ResolvedFilesystemPath } from "@/types/plugin";
import { describeFilesystemPath } from "./pluginPresentation";

/** Props for {@link PluginFilesystemPaths}. */
export interface PluginFilesystemPathsProps {
  /** The folders the manifest declares. */
  paths: readonly string[];
  /** Where each declared folder resolves on this computer, when known. */
  resolved?: readonly ResolvedFilesystemPath[];
}

/**
 * The folders a plugin's filesystem permission declares, one per line. A long
 * folder wraps at its separators, its later lines indented under its first
 * (#6392).
 */
export function PluginFilesystemPaths({ paths, resolved }: PluginFilesystemPathsProps) {
  return (
    <ul
      className="plugin-install__perm-paths"
      aria-label="Declared folders"
      data-testid="plugin-install-filesystem-paths"
    >
      {paths.map((path) => (
        <li key={path}>
          <BreakableToken text={describeFilesystemPath(path, resolved)} />
        </li>
      ))}
    </ul>
  );
}
