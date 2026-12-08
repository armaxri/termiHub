import { useCallback, useState } from "react";
import { open } from "@/services/nativeDialog";
import { toast } from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { reviewDownloadedPackage, type DownloadedPackageReview } from "./pluginDownloadReview";

/** What {@link usePluginFileInstall} hands its caller. */
export interface PluginFileInstall {
  /** Open the native file picker, validate the chosen package and stage it for review. */
  pickFile: () => Promise<void>;
  /** The package waiting in the install dialog, or `null` when none is open. */
  pending: DownloadedPackageReview | null;
  /** Stage a package from another route (index, URL), or clear it when the dialog closes. */
  setPending: (review: DownloadedPackageReview | null) => void;
}

/**
 * "Install from file…": the native picker → validate → review flow shared by the
 * Plugins view and Settings ▸ Plugins ▸ Add a plugin (#6678), so both places
 * open the same {@link PluginInstallDialog} with the same trust and signature
 * checks. Nothing is installed here; the dialog asks for confirmation.
 */
export function usePluginFileInstall(): PluginFileInstall {
  const [pending, setPending] = useState<DownloadedPackageReview | null>(null);

  const pickFile = useCallback(async () => {
    let filePath: string | null;
    try {
      filePath = (await open({
        multiple: false,
        directory: false,
        filters: [{ name: "termiHub plugin", extensions: ["termihub-plugin"] }],
      })) as string | null;
    } catch (err) {
      frontendLog("plugin_manager", `File picker failed: ${errorMessage(err)}`);
      toast.error(`Could not open file picker: ${errorMessage(err)}`);
      return;
    }
    if (!filePath) return;

    const toastId = toast.loading("Validating plugin…");
    try {
      const review = await reviewDownloadedPackage(filePath);
      toast.dismiss(toastId);
      setPending(review);
    } catch (err) {
      toast.error(`Invalid plugin package: ${errorMessage(err)}`, {
        id: toastId,
      });
    }
  }, []);

  return { pickFile, pending, setPending };
}
