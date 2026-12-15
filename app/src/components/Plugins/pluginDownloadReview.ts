import { assessPluginTrust, previewPlugin } from "@/services/api";
import type {
  PluginAccessDiff,
  PluginManifest,
  PluginTrustInfo,
  RefusedFilesystemPath,
  ResolvedFilesystemPath,
} from "@/types/plugin";

/**
 * A downloaded, checksum-verified package awaiting the install dialog — the
 * props {@link PluginInstallDialog} needs, shared by every flow that obtains a
 * package from the network (update check, plugin index, pasted URL).
 */
export interface DownloadedPackageReview {
  filePath: string;
  manifest: PluginManifest;
  trust: PluginTrustInfo;
  /** This computer's target triple (#3507). */
  hostPlatform: string;
  /** Whether the package ships a native library for this computer. */
  platformSupported: boolean;
  /** `${home}`/`${config}` folders resolved on this computer (#4533). */
  resolvedFilesystemPaths?: ResolvedFilesystemPath[];
  /** Declared folders termiHub refuses on this computer, with why (#7699). */
  refusedFilesystemPaths?: RefusedFilesystemPath[];
  /** The installed copy's version on an update or re-install (#4418). */
  installedVersion?: string;
  /** The access diff against the installed copy on an update or re-install (#4418). */
  accessDiff?: PluginAccessDiff;
}

/**
 * Read the install preview and trust assessment of a verified package at
 * `filePath` — exactly what a manual "Install from file…" shows — so a
 * network-obtained package goes through the same install dialog and gates.
 */
export async function reviewDownloadedPackage(filePath: string): Promise<DownloadedPackageReview> {
  const [preview, trust] = await Promise.all([
    previewPlugin(filePath),
    assessPluginTrust(filePath),
  ]);
  const {
    manifest,
    hostPlatform,
    platformSupported,
    resolvedFilesystemPaths,
    refusedFilesystemPaths,
    installedVersion,
    accessDiff,
  } = preview;
  return {
    filePath,
    manifest,
    trust,
    hostPlatform,
    platformSupported,
    resolvedFilesystemPaths,
    refusedFilesystemPaths,
    installedVersion,
    accessDiff,
  };
}
