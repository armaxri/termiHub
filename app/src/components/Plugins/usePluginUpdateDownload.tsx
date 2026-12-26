import { useCallback, useState, type ReactNode } from "react";
import { downloadPluginFromIndex, downloadPluginUpdate } from "@/services/api";
import type { InstalledPlugin } from "@/types/plugin";
import { toast } from "@/components/ui";
import type { EffectiveUpdate } from "@/plugins/pluginUpdateStore";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { PluginInstallDialog } from "./PluginInstallDialog";
import { reviewDownloadedPackage, type DownloadedPackageReview } from "./pluginDownloadReview";

/** What {@link usePluginUpdateDownload} gives. */
export interface PluginUpdateDownload {
  /** Download `update` of `plugin`, then open it in the install dialog. */
  download: (plugin: InstalledPlugin, update: EffectiveUpdate) => Promise<void>;
  /** The install dialog of a downloaded update, while one is open. */
  dialog: ReactNode;
}

/**
 * The one "Download & install…" flow of a plugin update (#3717): the detail
 * panel's button and the row menu's Update to vX… (#9307) both run it.
 * It downloads the offered version from its source, the backend verifies its
 * SHA-256 / id / version, and the package opens in the **same install dialog**
 * as a manual install. An update is never installed without that confirmation.
 */
export function usePluginUpdateDownload(): PluginUpdateDownload {
  const [pending, setPending] = useState<DownloadedPackageReview | null>(null);

  const download = useCallback(async (plugin: InstalledPlugin, update: EffectiveUpdate) => {
    const { id, name } = plugin.manifest;
    const toastId = toast.loading(`Downloading ${name} update…`);
    try {
      const filePath =
        update.source === "index"
          ? await downloadPluginFromIndex(id)
          : await downloadPluginUpdate(id);
      const review = await reviewDownloadedPackage(filePath);
      toast.dismiss(toastId);
      setPending(review);
    } catch (err) {
      frontendLog("plugin_update", `Downloading update for ${id} failed: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't download the update`, reason: err, id: toastId });
    }
  }, []);

  const dialog = pending ? (
    <PluginInstallDialog
      filePath={pending.filePath}
      manifest={pending.manifest}
      trust={pending.trust}
      hostPlatform={pending.hostPlatform}
      platformSupported={pending.platformSupported}
      resolvedFilesystemPaths={pending.resolvedFilesystemPaths}
      refusedFilesystemPaths={pending.refusedFilesystemPaths}
      installedVersion={pending.installedVersion}
      accessDiff={pending.accessDiff}
      onClose={() => setPending(null)}
    />
  ) : null;

  return { download, dialog };
}
