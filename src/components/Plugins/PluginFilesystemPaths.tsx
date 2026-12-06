import { BreakableToken } from "@/components/ui";
import type { ResolvedFilesystemPath } from "@/types/plugin";
import { describeFilesystemPath } from "./pluginPresentation";

/** Props for {@link PluginFilesystemPaths}. */
export interface PluginFilesystemPathsProps {
  /** The folders the manifest declares. */
  paths: readonly string[];
  /** Where each declared folder resolves on this computer, when known. */
  resolved?: readonly ResolvedFilesystemPath[];
  /** The list's test id; the install dialog's by default. */
  testId?: string;
}

/**
 * The folders a plugin's filesystem permission declares, one per line. A long
 * folder wraps at its separators, its later lines indented under its first
 * (#6392). Shared by the install dialog and the plugin detail tab (#6517).
 */
export function PluginFilesystemPaths({
  paths,
  resolved,
  testId = "plugin-install-filesystem-paths",
}: PluginFilesystemPathsProps) {
  return (
    <ul className="plugin-install__perm-paths" aria-label="Declared folders" data-testid={testId}>
      {paths.map((path) => (
        <li key={path}>
          <BreakableToken text={describeFilesystemPath(path, resolved)} />
        </li>
      ))}
    </ul>
  );
}
