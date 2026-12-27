import { FolderX } from "lucide-react";
import { BreakableToken, Callout } from "@/components/ui";
import type { RefusedFilesystemPath, ResolvedFilesystemPath } from "@/types/plugin";
import { describeFilesystemPath } from "./pluginPresentation";

/** Props for {@link PluginRefusedPaths}. */
export interface PluginRefusedPathsProps {
  /** The plugin's name, for the explanation. */
  pluginName: string;
  /** The declared folders termiHub refuses on this computer, with why. */
  refused: readonly RefusedFilesystemPath[];
  /** Where each declared folder resolves on this computer, when known. */
  resolved?: readonly ResolvedFilesystemPath[];
}

/**
 * The install dialog's "cannot be installed" call-out for a plugin that asks
 * for a folder termiHub refuses (#7699): its home folder, its own folders,
 * its install folder or a location whose files run as code outside the
 * sandbox. Each refused folder is listed with the reason, so the user sees it
 * before approving rather than the plugin failing to load afterwards.
 */
export function PluginRefusedPaths({ pluginName, refused, resolved }: PluginRefusedPathsProps) {
  return (
    <Callout
      tone="danger"
      icon={<FolderX />}
      title={`${pluginName} cannot be installed`}
      className="plugin-install__callout"
      data-testid="plugin-install-refused-paths"
    >
      <p>
        It asks for file access to {refused.length === 1 ? "a folder" : "folders"} termiHub never
        grants to a plugin, so it would not load. Ask the publisher for a version without{" "}
        {refused.length === 1 ? "it" : "them"}.
      </p>
      <ul className="plugin-install__perm-paths" aria-label="Refused folders">
        {refused.map(({ declared, reason }) => (
          <li key={declared} data-testid="plugin-install-refused-path">
            <BreakableToken text={describeFilesystemPath(declared, resolved)} /> — it {reason}.
          </li>
        ))}
      </ul>
    </Callout>
  );
}
