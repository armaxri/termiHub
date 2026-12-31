import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { FileUp, Link, RefreshCw, ShieldAlert, ShieldCheck, Store } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { downloadPluginFromIndex, fetchPluginIndex } from "@/services/api";
import type {
  PluginIndexEntryView,
  PluginIndexError,
  PluginIndexResult,
  PluginIndexSignatureStatus,
} from "@/types/plugin";
import { Button, EmptyState, ListEmptyState, SearchInput, toast } from "@/components/ui";
import { PluginInstallDialog } from "@/components/Plugins/PluginInstallDialog";
import { reviewDownloadedPackage } from "@/components/Plugins/pluginDownloadReview";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { usePluginUpdateStore } from "@/plugins/pluginUpdateStore";
import { PluginCatalogEntryCard } from "./PluginCatalogEntryCard";
import { PluginUrlInstall } from "./PluginUrlInstall";
import { PluginIndexUrlOverride } from "./PluginIndexUrlOverride";
import { PluginIndexLoadError, toPluginIndexError } from "./PluginIndexLoadError";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { useSettingsSave } from "./settingsSave";
import { usePluginFileInstall } from "@/components/Plugins/usePluginFileInstall";
import "./PluginCatalogSettings.css";
import { itemMatchesQuery } from "@/hooks/useListFilter";
import { SettingsField } from "./SettingsField";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { PLUGIN_BROWSE_ANCHOR, settingAnchor, settingAnchorProps } from "./settingsAnchors";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { quoteName } from "@/utils/joinWords";
import { noResultsLabel, searchPlaceholder } from "@/utils/searchHighlight";
type LoadState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "loaded"; result: PluginIndexResult }
  | { phase: "error"; error: PluginIndexError };

/** The searchable fields of a catalog entry: name, id, author and description. */
function catalogEntryFields(view: PluginIndexEntryView): ReadonlyArray<string> {
  const { name, id, author, description } = view.entry;
  return [name, id, author, description];
}

/**
 * Case- and diacritic-insensitive substring match on name, id, author and
 * description, through the shared {@link itemMatchesQuery} (#4582).
 */
export function entryMatches(view: PluginIndexEntryView, query: string): boolean {
  return itemMatchesQuery(view, catalogEntryFields, query.trim());
}

/**
 * How the loaded index was authenticated (#3716). The backend has already
 * refused an index whose signature is present but invalid, and the default
 * index without one in release builds — this only reports what was accepted.
 */
export function IndexSignatureNotice({ status }: { status: PluginIndexSignatureStatus }) {
  switch (status) {
    case "verified":
      return (
        <p
          className="plugin-catalog__signature plugin-catalog__signature--verified"
          data-testid="plugin-catalog-signature"
          data-status={status}
        >
          <ShieldCheck size={ICON_SIZE.sm} aria-hidden="true" /> Signature verified — this index is
          signed by the termiHub plugin-index key.
        </p>
      );
    case "unsigned":
      return (
        <p
          className="plugin-catalog__signature plugin-catalog__signature--unsigned"
          role="status"
          data-testid="plugin-catalog-signature"
          data-status={status}
        >
          <ShieldAlert size={ICON_SIZE.sm} aria-hidden="true" /> Unsigned index — its contents are
          not verified. Only use indexes you trust; every package is still reviewed before install.
        </p>
      );
    case "notConfigured":
      return (
        <p
          className="plugin-catalog__signature plugin-catalog__signature--unchecked"
          data-testid="plugin-catalog-signature"
          data-status={status}
        >
          <MEANING_ICONS.unverifiedIdentity size={ICON_SIZE.sm} aria-hidden="true" /> Signature not
          checked — this termiHub build has no plugin-index signing key yet. Every package is still
          reviewed before install.
        </p>
      );
  }
}

/** Props for {@link PluginCatalogSettings}. */
export interface PluginCatalogSettingsProps {
  /** Settings search matched the index URL: open its disclosure. */
  revealIndexUrl?: boolean;
  /** Settings search matched install-from-URL: open that form. */
  revealUrlInstall?: boolean;
  /**
   * Opened from "Browse plugins…" (#9848): load the index on arrival, as a
   * click on Browse… would, then focus the catalog search. That click is the
   * user's request to fetch it, so the privacy rule still holds.
   */
  autoBrowse?: boolean;
  /** Called once the {@link autoBrowse} request is taken, so it is not repeated. */
  onAutoBrowseDone?: () => void;
}

/**
 * Settings → Plugins → Add a plugin (#6678).
 *
 * Every way to add a plugin, side by side: **Browse…** lists the curated plugin
 * index with each plugin's compatibility on this computer, **From file…** picks
 * a local package, and **From URL…** downloads one by URL and SHA-256. The
 * index is fetched by the backend, and only when the user clicks Browse /
 * Refresh, or "Browse plugins…" in the Plugins view (#9848); its URL is an
 * advanced override folded under the routes. Every route ends in the **same
 * install dialog** as the Plugins view's "Install from file…": downloads are
 * checksum-verified first, and nothing is installed, enabled or trusted
 * without the user's confirmation.
 */
export function PluginCatalogSettings({
  revealIndexUrl = false,
  revealUrlInstall = false,
  autoBrowse = false,
  onAutoBrowseDone,
}: PluginCatalogSettingsProps = {}) {
  const plugins = useAppStore((s) => s.plugins);
  const customIndexUrl = useProjectedSettings().pluginIndexUrl?.trim() || null;
  const saveSettings = useSettingsSave();

  const [load, setLoad] = useState<LoadState>({ phase: "idle" });
  const [query, setQuery] = useState("");
  const [urlInvalid, setUrlInvalid] = useState(false);
  const [urlInstallOpen, setUrlInstallOpen] = useState(false);
  const { pickFile, pending, setPending } = usePluginFileInstall();
  const urlInstallId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  // Set by a "Browse plugins…" arrival: focus the search once the list shows.
  const [focusSearchOnLoad, setFocusSearchOnLoad] = useState(false);

  useEffect(() => {
    if (revealUrlInstall) setUrlInstallOpen(true);
  }, [revealUrlInstall]);

  const resetLoad = useCallback(() => setLoad({ phase: "idle" }), []);

  /** Load the index; resolves `false` when it failed (the error state shows why). */
  const handleLoad = useCallback(async (): Promise<boolean> => {
    setLoad({ phase: "loading" });
    try {
      const result = await fetchPluginIndex();
      // Share the offers with the Plugins sidebar badge and detail panel.
      usePluginUpdateStore.getState().recordIndex(result);
      setLoad({ phase: "loaded", result });
      return true;
    } catch (err) {
      const error = toPluginIndexError(err);
      frontendLog(
        "plugin_catalog",
        `Loading the plugin index failed (${error.kind}): ${error.message}`
      );
      setLoad({ phase: "error", error });
      return false;
    }
  }, []);

  // Browse… / Refresh: a failed load rejects, so the async Button ends idle
  // instead of flashing success (#9995). The error callout is the report, so
  // the Button adds no toast (errorToast={false}).
  const handleLoadClick = useCallback(async () => {
    if (!(await handleLoad())) throw new Error("The plugin index did not load");
  }, [handleLoad]);

  // "Browse plugins…" (#9848): load on arrival, unless a list is already shown.
  // Taken at once, so revisiting the page later does not fetch again.
  const loadPhase = load.phase;
  const autoBrowseTakenRef = useRef(false);
  useEffect(() => {
    if (!autoBrowse) {
      autoBrowseTakenRef.current = false;
      return;
    }
    if (autoBrowseTakenRef.current) return;
    autoBrowseTakenRef.current = true;
    onAutoBrowseDone?.();
    setFocusSearchOnLoad(true);
    if (loadPhase !== "loaded" && loadPhase !== "loading") void handleLoad();
  }, [autoBrowse, onAutoBrowseDone, loadPhase, handleLoad]);

  useEffect(() => {
    if (!focusSearchOnLoad || loadPhase === "loading") return;
    if (loadPhase === "loaded") searchRef.current?.focus({ preventScroll: true });
    setFocusSearchOnLoad(false);
  }, [focusSearchOnLoad, loadPhase]);

  // A failed load from a custom index: go back to the default one and load it.
  const handleUseDefaultIndex = useCallback(async () => {
    if (await saveSettings((s) => ({ ...s, pluginIndexUrl: undefined }))) await handleLoad();
  }, [saveSettings, handleLoad]);

  const handleInstall = useCallback(
    async (view: PluginIndexEntryView) => {
      const toastId = toast.loading(`Downloading ${view.entry.name}…`);
      try {
        const review = await reviewDownloadedPackage(await downloadPluginFromIndex(view.entry.id));
        toast.dismiss(toastId);
        setPending(review);
      } catch (err) {
        frontendLog("plugin_catalog", `Download of ${view.entry.id} failed: ${errorMessage(err)}`);
        toast.failure({
          title: `Couldn't download ${quoteName(view.entry.name)}`,
          reason: err,
          id: toastId,
        });
      }
    },
    [setPending]
  );

  const installedVersions = useMemo(
    () => new Map(plugins.map((p) => [p.manifest.id, p.manifest.version])),
    [plugins]
  );

  const entries = load.phase === "loaded" ? load.result.entries : [];
  const visible = entries.filter((e) => entryMatches(e, query));

  return (
    <div className="settings-panel__category">
      <div
        className="settings-panel__section"
        data-testid="settings-plugin-catalog"
        {...settingAnchorProps(PLUGIN_BROWSE_ANCHOR)}
      >
        <SettingsSectionHeading>Add a plugin</SettingsSectionHeading>
        <p className="settings-panel__description">
          Browse the curated plugin index, or install a package from a file or a URL. The index is
          only fetched when you browse it, and downloads are checked against their SHA-256 checksum.
          Every route ends in the same review — nothing is installed or trusted automatically.
        </p>

        {/* The three routes are one row's actions, as on every page (#9434). */}
        <SettingsField
          label="Install a plugin"
          hint="From the plugin index, a package file or an https:// link."
          actions={
            <>
              <Button
                variant="secondary"
                size="sm"
                icon={
                  load.phase === "loaded" ? (
                    <RefreshCw size={ICON_SIZE.sm} />
                  ) : (
                    <Store size={ICON_SIZE.sm} />
                  )
                }
                onClick={handleLoadClick}
                disabled={load.phase === "loading" || urlInvalid}
                errorToast={false}
                data-testid="plugin-catalog-load"
              >
                {load.phase === "loaded" ? "Refresh" : "Browse…"}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<FileUp size={ICON_SIZE.sm} />}
                onClick={pickFile}
                {...settingAnchorProps(settingAnchor("pluginInstallFromFile"))}
                data-testid="plugin-settings-install-from-file"
              >
                From file…
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<Link size={ICON_SIZE.sm} />}
                aria-expanded={urlInstallOpen}
                aria-controls={urlInstallId}
                onClick={() => setUrlInstallOpen((v) => !v)}
                {...settingAnchorProps(settingAnchor("pluginInstallFromUrl"))}
                data-testid="plugin-url-install-toggle"
              >
                From URL…
              </Button>
            </>
          }
        />

        {urlInstallOpen && <PluginUrlInstall id={urlInstallId} onReady={setPending} />}

        <PluginIndexUrlOverride
          reveal={revealIndexUrl}
          onInvalidChange={setUrlInvalid}
          onSaved={resetLoad}
        />

        {load.phase === "loading" && <EmptyState loading title="Loading plugin index…" />}
        {load.phase === "error" && (
          <PluginIndexLoadError
            error={load.error}
            customIndexUrl={customIndexUrl}
            onRetry={() => void handleLoad()}
            onUseDefault={() => void handleUseDefaultIndex()}
          />
        )}
        {load.phase === "loaded" && (
          <>
            <IndexSignatureNotice status={load.result.signature} />
            {entries.length > 0 && (
              <SearchInput
                ref={searchRef}
                size="sm"
                placeholder={searchPlaceholder("plugins")}
                aria-label={searchPlaceholder("plugins")}
                value={query}
                onValueChange={setQuery}
                clearLabel="Clear plugin index search"
                data-testid="plugin-catalog-search"
              />
            )}
            {entries.length === 0 ? (
              <ListEmptyState
                title="No plugins in this index yet"
                hint="Plugins its publisher adds to the index are listed here."
                data-testid="plugin-catalog-empty"
              />
            ) : visible.length === 0 ? (
              <EmptyState
                announce
                title={noResultsLabel("plugins", query)}
                data-testid="plugin-catalog-empty"
              />
            ) : (
              <ul className="plugin-catalog__list" data-testid="plugin-catalog-list">
                {visible.map((view) => (
                  <PluginCatalogEntryCard
                    key={view.entry.id}
                    view={view}
                    liveInstalledVersion={installedVersions.get(view.entry.id) ?? null}
                    onInstall={handleInstall}
                  />
                ))}
              </ul>
            )}
          </>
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
