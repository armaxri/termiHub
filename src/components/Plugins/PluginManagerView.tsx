import { useCallback, useState } from "react";
import { CircleArrowUp, FileUp, Puzzle, RefreshCw, Store } from "lucide-react";
import { open } from "@/services/nativeDialog";
import { useAppStore } from "@/store/appStore";
import type { InstalledPlugin } from "@/types/plugin";
import {
  BreakableToken,
  Button,
  SearchInput,
  StatusDot,
  Tooltip,
  toast,
  EmptyState,
  SidebarEmptyState,
} from "@/components/ui";
import { rowTooltipDescription } from "@/components/SidebarListItem/rowTooltip";
import { useListFilter, type ListFilterFields } from "@/hooks/useListFilter";
import { frontendLog } from "@/utils/frontendLog";
import {
  pluginDotLabel,
  pluginDotState,
  pluginDotTone,
  pluginRowMarker,
  pluginRowTooltip,
  pluginTypeIcon,
  pluginTypeName,
} from "./pluginPresentation";
import { PluginInstallDialog } from "./PluginInstallDialog";
import { reviewDownloadedPackage, type DownloadedPackageReview } from "./pluginDownloadReview";
import "./Plugins.css";
import { PLUGIN_BROWSE_ANCHOR } from "@/components/Settings/settingsAnchors";
import { errorMessage } from "@/utils/errorMessage";
import {
  hasAvailableUpdate,
  hasUpdateSource,
  usePluginUpdateStore,
} from "@/plugins/pluginUpdateStore";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName } from "@/components/ui/TruncatedText";
/**
 * Searchable text of a plugin: its manifest name and short description
 * (#5789). Module-level so the {@link useListFilter} memo stays stable.
 */
const pluginNameFields: ListFilterFields<InstalledPlugin> = (plugin) => [
  plugin.manifest.name,
  plugin.manifest.description,
];

/**
 * The Plugins sidebar view (#1997): a search box, the installed-plugin list, and
 * a footer with both install routes, "Browse plugins…" (Settings ▸ Plugins ▸
 * Browse plugins) and "Install from file…" (#6476). With nothing installed the
 * search box and footer give way to an empty state that says what plugins are
 * and offers the same two actions. Each plugin is a row with a state dot
 * (green enabled / grey disabled / red error), a type icon, its name, and
 * description. The dot and the icon name themselves in a tooltip and as their
 * accessible names (#5931). Selecting a row opens the plugin's detail panel in the main area.
 *
 * The list and all mutations are driven by the plugin store slice (#1993); this
 * component only projects it and dispatches the native file-picker → validate →
 * confirm install flow.
 */
export function PluginManagerView() {
  const plugins = useAppStore((s) => s.plugins);
  const selectedPluginId = useAppStore((s) => s.selectedPluginId);
  const selectPlugin = useAppStore((s) => s.selectPlugin);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);

  const updateEntries = usePluginUpdateStore((s) => s.entries);
  const indexOffers = usePluginUpdateStore((s) => s.indexOffers);
  const checkingAll = usePluginUpdateStore((s) => s.checkingAll);
  const checkForUpdates = usePluginUpdateStore((s) => s.checkForUpdates);

  const [pending, setPending] = useState<DownloadedPackageReview | null>(null);

  // Every installed plugin can be checked: its own `updateUrl` and/or the
  // plugin index.
  const updatable = plugins.length > 0;

  const handleCheckUpdates = useCallback(async () => {
    await checkForUpdates();
    const { entries, indexOffers: offers, indexError } = usePluginUpdateStore.getState();
    const available = plugins.filter((p) => hasAvailableUpdate(entries, p, offers)).length;
    const failed = plugins.filter(
      (p) => hasUpdateSource(p) && entries[p.manifest.id]?.phase === "error"
    ).length;
    // Available updates show on their plugins' rows (#5859).
    if (available > 0) return;
    if (failed > 0) {
      toast.error(`Update check failed for ${failed} ${failed === 1 ? "plugin" : "plugins"}`);
    } else if (indexError !== null) {
      toast.error(`Could not check the plugin index: ${indexError}`);
    } else {
      // toast-policy: explains-outcome — the check changed nothing, and this says so
      toast.info("All plugins are up to date");
    }
  }, [checkForUpdates, plugins]);

  const { query, setQuery, filtered } = useListFilter(plugins, pluginNameFields);
  const empty = plugins.length === 0;

  // The plugin index lives in Settings ▸ Plugins (#6476); land on its section.
  const handleBrowse = useCallback(
    () => openSettingsTab({ category: "plugins", section: PLUGIN_BROWSE_ANCHOR }),
    [openSettingsTab]
  );

  const handlePickFile = useCallback(async () => {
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

  const browseButton = (
    <Button
      variant="secondary"
      size="sm"
      fullWidth
      icon={<Store size={ICON_SIZE.sm} />}
      onClick={handleBrowse}
      data-testid="plugin-browse"
    >
      Browse plugins…
    </Button>
  );
  const installButton = (
    <Button
      variant="secondary"
      size="sm"
      fullWidth
      icon={<FileUp size={ICON_SIZE.sm} />}
      onClick={handlePickFile}
      data-testid="plugin-install-from-file"
    >
      Install from file…
    </Button>
  );

  return (
    <div className="plugin-manager" data-testid="plugin-manager">
      {/* A search box over an empty list adds nothing (#6476). */}
      {!empty && (
        <div className="plugin-manager__search">
          <SearchInput
            size="sm"
            placeholder="Search plugins…"
            aria-label="Search plugins"
            value={query}
            onValueChange={setQuery}
            clearLabel="Clear plugin search"
            data-testid="plugin-search"
          />
        </div>
      )}

      <div className="plugin-manager__list" data-testid="plugin-list">
        {empty ? (
          <SidebarEmptyState
            icon={Puzzle}
            title="No plugins yet"
            purpose="Plugins add connection types and tools."
            primaryAction={{
              label: "Browse plugins…",
              icon: <Store size={ICON_SIZE.sm} />,
              onClick: handleBrowse,
              testId: "plugin-browse",
            }}
            secondaryAction={{
              label: "Install from file…",
              icon: <FileUp size={ICON_SIZE.sm} />,
              onClick: () => void handlePickFile(),
              testId: "plugin-install-from-file",
            }}
            data-testid="plugin-list-empty"
          />
        ) : (
          <>
            <div className="ui-section-label plugin-manager__sep">Installed ({plugins.length})</div>
            {filtered.length === 0 ? (
              <EmptyState title="No plugins match your search" data-testid="plugin-list-empty" />
            ) : (
              filtered.map((plugin, _index, rows) => {
                const { manifest, state } = plugin;
                const dot = pluginDotState(state);
                const TypeIcon = pluginTypeIcon(manifest.extensions);
                const typeName = pluginTypeName(manifest.extensions);
                const dotLabel = pluginDotLabel(state);
                const isSelected = manifest.id === selectedPluginId;
                const marker = pluginRowMarker(state);
                const tooltip = pluginRowTooltip(manifest);
                const description = manifest.description.trim();
                return (
                  <Tooltip
                    key={manifest.id}
                    side="right"
                    align="start"
                    data-testid={`plugin-tooltip-${manifest.id}`}
                    content={
                      <span className="plugin-row__tooltip">
                        <span className="plugin-row__tooltip-name">{manifest.name}</span>
                        {/* In full: the row shows two lines of it (#6342). */}
                        {description && <span>{description}</span>}
                        {tooltip.map((line) => (
                          <span key={line}>{line}</span>
                        ))}
                      </span>
                    }
                  >
                    {/* eslint-disable-next-line jsx-a11y/role-supports-aria-props -- aria-description is an ARIA 1.3 global attribute the lint does not know yet; it carries the tooltip lines like every sidebar row (rowTooltipDescription) */}
                    <button
                      type="button"
                      className={`plugin-row${isSelected ? " plugin-row--selected" : ""}${
                        dot === "disabled" ? " plugin-row--disabled" : ""
                      }`}
                      onClick={() => selectPlugin(manifest.id)}
                      aria-description={rowTooltipDescription(tooltip)}
                      data-testid={`plugin-row-${manifest.id}`}
                    >
                      {/* #5931: the dot and the type icon say what they mean on
                          hover and to a screen reader. */}
                      <StatusDot
                        tone={pluginDotTone(dot)}
                        label={dotLabel}
                        title={dotLabel}
                        testId={`plugin-state-dot-${manifest.id}`}
                      />
                      <span
                        className="plugin-row__icon"
                        role="img"
                        aria-label={typeName}
                        title={typeName}
                        data-testid={`plugin-type-icon-${manifest.id}`}
                      >
                        <TypeIcon aria-hidden="true" />
                      </span>
                      <span className="plugin-row__text">
                        <span
                          className="plugin-row__name"
                          // The row's tooltip leads with the full name (#6462).
                          data-full-text-tooltip=""
                        >
                          <CutName
                            text={manifest.name}
                            siblings={rows.map((row) => row.manifest.name)}
                          />
                        </span>
                        {description && (
                          <span
                            className="plugin-row__description"
                            data-testid={`plugin-description-${manifest.id}`}
                          >
                            <BreakableToken text={description} />
                          </span>
                        )}
                      </span>
                      {hasAvailableUpdate(updateEntries, plugin, indexOffers) && (
                        <CircleArrowUp
                          className="plugin-row__update"
                          aria-label="Update available"
                          data-testid={`plugin-update-badge-${manifest.id}`}
                        />
                      )}
                      {marker && (
                        <span
                          className={`plugin-row__marker${
                            dot === "error" ? " plugin-row__marker--error" : ""
                          }`}
                          data-testid={`plugin-marker-${manifest.id}`}
                        >
                          {marker}
                        </span>
                      )}
                    </button>
                  </Tooltip>
                );
              })
            )}
          </>
        )}
      </div>

      {!empty && (
        <div className="plugin-manager__footer">
          {updatable && (
            <Button
              variant="ghost"
              size="sm"
              fullWidth
              icon={<RefreshCw size={ICON_SIZE.sm} />}
              onClick={handleCheckUpdates}
              disabled={checkingAll}
              errorToast={false}
              data-testid="plugin-check-updates"
            >
              Check for updates
            </Button>
          )}
          {browseButton}
          {installButton}
        </div>
      )}

      {pending && (
        <PluginInstallDialog
          filePath={pending.filePath}
          manifest={pending.manifest}
          trust={pending.trust}
          hostPlatform={pending.hostPlatform}
          platformSupported={pending.platformSupported}
          resolvedFilesystemPaths={pending.resolvedFilesystemPaths}
          installedVersion={pending.installedVersion}
          accessDiff={pending.accessDiff}
          onClose={() => setPending(null)}
        />
      )}
    </div>
  );
}
