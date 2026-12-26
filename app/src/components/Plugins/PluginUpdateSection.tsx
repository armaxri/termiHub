import { useCallback, useState } from "react";
import { openExternalUrl } from "@/services/openExternalUrl";
import { CircleCheck, Download, RefreshCw, ScrollText } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { downloadPluginFromIndex, downloadPluginUpdate } from "@/services/api";
import type { InstalledPlugin } from "@/types/plugin";
import { Button, toast } from "@/components/ui";
import {
  currentEntry,
  effectiveUpdate,
  hasUpdateSource,
  usePluginUpdateStore,
} from "@/plugins/pluginUpdateStore";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { PluginInstallDialog } from "./PluginInstallDialog";
import { reviewDownloadedPackage, type DownloadedPackageReview } from "./pluginDownloadReview";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./Plugins.css";

/** Props for {@link PluginUpdateSection}. */
export interface PluginUpdateSectionProps {
  /**
   * The installed plugin. It declares a `manifest.updateUrl`, or the plugin
   * index offers an update for it (or both).
   */
  plugin: InstalledPlugin;
}

/**
 * The "Updates" block of the plugin detail panel (#3717), shown for a
 * plugin that declares an `updateUrl` or that the plugin index offers an update
 * for.
 *
 * "Check for updates" asks the backend to fetch the plugin's update document
 * and the plugin index; nothing is downloaded. When a newer version is offered
 * (by the winning source, see `effectiveUpdate`), "Download & install…"
 * downloads it, the backend verifies its SHA-256 / id / version, and the package
 * then opens in the **same install dialog** as a manual install — trust banner,
 * permissions, and the downgrade / same-version confirmation all apply. An
 * update is never installed without that confirmation.
 */
export function PluginUpdateSection({ plugin }: PluginUpdateSectionProps) {
  const entry = usePluginUpdateStore((s) => currentEntry(s.entries, plugin));
  const entries = usePluginUpdateStore((s) => s.entries);
  const indexOffers = usePluginUpdateStore((s) => s.indexOffers);
  const checkingIndex = usePluginUpdateStore((s) => s.checkingIndex);
  const indexError = usePluginUpdateStore((s) => s.indexError);
  const checkForUpdates = usePluginUpdateStore((s) => s.checkForUpdates);
  const checkIndexForUpdates = usePluginUpdateStore((s) => s.checkIndexForUpdates);
  const [pending, setPending] = useState<DownloadedPackageReview | null>(null);

  const { id, name } = plugin.manifest;
  const hasOwnSource = hasUpdateSource(plugin);
  const update = effectiveUpdate(entries, indexOffers, plugin);
  const fromIndex = update?.source === "index";

  const handleCheck = useCallback(async () => {
    await Promise.all([hasOwnSource ? checkForUpdates([id]) : null, checkIndexForUpdates()]);
  }, [checkForUpdates, checkIndexForUpdates, hasOwnSource, id]);

  const handleDownload = useCallback(async () => {
    const toastId = toast.loading(`Downloading ${name} update…`);
    try {
      const filePath = fromIndex
        ? await downloadPluginFromIndex(id)
        : await downloadPluginUpdate(id);
      const review = await reviewDownloadedPackage(filePath);
      toast.dismiss(toastId);
      setPending(review);
    } catch (err) {
      frontendLog("plugin_update", `Downloading update for ${id} failed: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't download the update`, reason: err, id: toastId });
    }
  }, [fromIndex, id, name]);

  const handleChangelog = useCallback(async (url: string) => {
    try {
      await openExternalUrl(url);
    } catch (err) {
      toast.failure({ title: `Couldn't open the changelog`, reason: err });
    }
  }, []);

  // The own-source outcome is only described when the index does not win.
  const outcome = entry?.phase === "checked" && !fromIndex ? entry.outcome : null;
  const checking = entry?.phase === "checking" || checkingIndex;

  return (
    <div className="plugin-detail__block" data-testid="plugin-update">
      <div className="ui-section-label plugin-detail__section-title">Updates</div>

      {checking && (
        <p className="plugin-update__line" data-testid="plugin-update-checking">
          <RefreshCw className="plugin-update__icon" aria-hidden="true" />
          Checking for updates…
        </p>
      )}

      {entry?.phase === "error" && (
        <p
          className="plugin-update__line plugin-update__line--error"
          data-testid="plugin-update-error"
        >
          <MEANING_ICONS.failure
            className={`plugin-update__icon ${MEANING_TONE_CLASS.failure}`}
            aria-hidden="true"
          />
          Update check failed: {entry.error}
        </p>
      )}

      {outcome?.status === "upToDate" && (
        <p className="plugin-update__line" data-testid="plugin-update-uptodate">
          <CircleCheck className="plugin-update__icon plugin-update__icon--ok" aria-hidden="true" />
          Up to date — the latest published version is v{outcome.latestVersion}.
        </p>
      )}

      {outcome?.status === "incompatibleHost" && (
        <p className="plugin-update__line" data-testid="plugin-update-incompatible">
          <MEANING_ICONS.warning
            className={`plugin-update__icon ${MEANING_TONE_CLASS.warning}`}
            aria-hidden="true"
          />
          v{outcome.latestVersion} is available but needs a newer termiHub (plugin ABI{" "}
          {outcome.minHostAbi}). Update termiHub first.
        </p>
      )}

      {!hasOwnSource && !update && !checking && indexError !== null && (
        <p
          className="plugin-update__line plugin-update__line--error"
          data-testid="plugin-update-index-error"
        >
          <MEANING_ICONS.failure
            className={`plugin-update__icon ${MEANING_TONE_CLASS.failure}`}
            aria-hidden="true"
          />
          Plugin index check failed: {indexError}
        </p>
      )}

      {update?.source === "index" && (
        <p
          className="plugin-update__line plugin-update__line--available"
          data-testid="plugin-update-index-available"
        >
          <MEANING_ICONS.update
            className="plugin-update__icon plugin-update__icon--accent"
            aria-hidden="true"
          />
          Update available (plugin index): v{plugin.manifest.version} → v{update.version}
        </p>
      )}

      {outcome?.status === "updateAvailable" && (
        <p
          className="plugin-update__line plugin-update__line--available"
          data-testid="plugin-update-available"
        >
          <MEANING_ICONS.update
            className="plugin-update__icon plugin-update__icon--accent"
            aria-hidden="true"
          />
          Update available: v{plugin.manifest.version} → v{outcome.latestVersion}
        </p>
      )}

      {!entry && !update && !checking && (hasOwnSource || indexError === null) && (
        <p
          className="plugin-update__line plugin-update__line--muted"
          data-testid="plugin-update-idle"
        >
          {hasOwnSource ? "This plugin publishes updates." : "Listed in the plugin index."} termiHub
          only checks when you ask (or when periodic checks are turned on in Settings ▸ Plugins) and
          never installs without your confirmation.
        </p>
      )}

      <div className="plugin-update__actions">
        <Button
          variant="secondary"
          size="sm"
          icon={<RefreshCw size={ICON_SIZE.sm} />}
          onClick={handleCheck}
          disabled={checking}
          errorToast={false}
          data-testid="plugin-update-check"
        >
          Check for updates
        </Button>
        {update && (
          <Button
            variant="primary"
            size="sm"
            icon={<Download size={ICON_SIZE.sm} />}
            onClick={handleDownload}
            errorToast={false}
            data-testid={fromIndex ? "plugin-update-index-download" : "plugin-update-download"}
          >
            Download &amp; install…
          </Button>
        )}
        {outcome?.changelogUrl && outcome.status !== "upToDate" && (
          <Button
            variant="ghost"
            size="sm"
            icon={<ScrollText size={ICON_SIZE.sm} />}
            onClick={() => handleChangelog(outcome.changelogUrl ?? "")}
            opensExternal
            data-testid="plugin-update-changelog"
          >
            Changelog
          </Button>
        )}
      </div>

      {pending && (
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
      )}
    </div>
  );
}
