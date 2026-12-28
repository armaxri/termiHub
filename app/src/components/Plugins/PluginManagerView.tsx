import { useCallback, useMemo } from "react";
import { autoDisabledReason } from "@/components/Settings/nativePluginSandbox";
import { usePluginSandbox } from "@/store/usePluginSandbox";
import { FileUp, Puzzle, RefreshCw, Store } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import type { InstalledPlugin } from "@/types/plugin";
import { SidebarEmptyState, SidebarSearch, toast } from "@/components/ui";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { useListFilter, type ListFilterFields } from "@/hooks/useListFilter";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { PluginRow } from "./PluginRow";
import { usePluginActions } from "./usePluginActions";
import { PluginInstallDialog } from "./PluginInstallDialog";
import { usePluginFileInstall } from "./usePluginFileInstall";
import { usePluginUpdateDownload } from "./usePluginUpdateDownload";
import "./Plugins.css";
import { PLUGIN_BROWSE_ANCHOR } from "@/components/Settings/settingsAnchors";
import {
  effectiveUpdate,
  hasAvailableUpdate,
  hasUpdateSource,
  usePluginUpdateStore,
  type PluginUpdateEntry,
} from "@/plugins/pluginUpdateStore";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * Searchable text of a plugin: its manifest name and short description
 * (#5789). Module-level so the {@link useListFilter} memo stays stable.
 */
const pluginNameFields: ListFilterFields<InstalledPlugin> = (plugin) => [
  plugin.manifest.name,
  plugin.manifest.description,
];

/**
 * Whether the last update check of `plugin` failed (#7160): only for a plugin
 * with its own update source, whose check has an entry of its own.
 */
function updateCheckFailed(
  entries: Record<string, PluginUpdateEntry>,
  plugin: InstalledPlugin
): boolean {
  return hasUpdateSource(plugin) && entries[plugin.manifest.id]?.phase === "error";
}

/** Why the last update check of `plugin` failed (#9307), or `null` when it did not. */
function updateCheckError(
  entries: Record<string, PluginUpdateEntry>,
  plugin: InstalledPlugin
): string | null {
  const entry = entries[plugin.manifest.id];
  return updateCheckFailed(entries, plugin) && entry?.phase === "error" ? entry.error : null;
}

/** How many plugins a failed update check names before "and N more". */
const LISTED_PLUGINS = 3;

/** `“A”`, `“A” and “B”`, `“A”, “B” and “C”`, or `“A”, “B”, “C” and 2 more`. */
function pluginNameList(plugins: readonly InstalledPlugin[]): string {
  const names = plugins.map((p) => `“${p.manifest.name}”`);
  if (names.length <= 1) return names.join("");
  if (names.length <= LISTED_PLUGINS) {
    return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  }
  return `${names.slice(0, LISTED_PLUGINS).join(", ")} and ${names.length - LISTED_PLUGINS} more`;
}

/**
 * "Check for updates" (#7160): checks every plugin, then reports what
 * the rows cannot say on their own. Available updates show on their rows
 * (#5859). Failed checks are reported even when updates were found: the toast
 * names the plugins (the first three, then "and N more"), gives the reason
 * when they share one and offers Retry. Each failed row also carries the
 * failure mark and says why under it, with its own Retry (#9307).
 */
async function checkAllPluginUpdates(): Promise<void> {
  const { checkForUpdates } = usePluginUpdateStore.getState();
  await checkForUpdates();
  const { plugins } = useAppStore.getState();
  const { entries, indexOffers, indexError } = usePluginUpdateStore.getState();
  const retry = () => void checkAllPluginUpdates();
  const failed = plugins.filter((p) => updateCheckFailed(entries, p));
  // Failures are reported even when updates were found (#7160).
  if (failed.length > 0) {
    const reasons = new Set(
      failed.map((p) => {
        const entry = entries[p.manifest.id];
        return entry?.phase === "error" ? entry.error : "";
      })
    );
    toast.failure({
      title: `Couldn't check ${pluginNameList(failed)} for updates`,
      reason: reasons.size === 1 ? [...reasons][0] || undefined : undefined,
      retry,
      retryTestId: "plugin-check-updates-retry",
      testId: "plugin-check-updates-failed",
    });
    return;
  }
  if (indexError !== null) {
    toast.failure({ title: "Couldn't check the plugin index", reason: indexError, retry });
    return;
  }
  if (plugins.some((p) => hasAvailableUpdate(entries, p, indexOffers))) return;
  // toast-policy: explains-outcome — the check changed nothing, and this says so
  toast.info("All plugins are up to date");
}

/**
 * The Plugins sidebar view (#1997): a search box, the installed-plugin list, and
 * a footer with both install routes, "Browse plugins…" (Settings ▸ Plugins ▸
 * Add a plugin, which also offers both other routes, #6678) and "Install from file…" (#6476). With nothing installed the
 * search box and footer give way to an empty state that says what plugins are
 * and offers the same two actions. Each plugin is a row with a state dot
 * (green enabled / grey disabled / red error / hollow ring not running, #6922), a type icon, its name, and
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
  const frontendPluginsEnabled = useProjectedSettings().frontendPluginsEnabled ?? false;
  // Why the host switched a plugin off, so a crashed one reads apart (#8176).
  const sandbox = usePluginSandbox();

  const updateEntries = usePluginUpdateStore((s) => s.entries);
  const indexOffers = usePluginUpdateStore((s) => s.indexOffers);
  const checkingAll = usePluginUpdateStore((s) => s.checkingAll);

  const { pickFile: handlePickFile, pending, setPending } = usePluginFileInstall();

  const handleCheckUpdates = useCallback(() => checkAllPluginUpdates(), []);

  const { query, setQuery, filtered, countLabel, hitOf } = useListFilter(plugins, pluginNameFields);
  const empty = plugins.length === 0;

  const names = useMemo(() => filtered.map((p) => p.manifest.name), [filtered]);
  // Enable, disable and uninstall ask what the detail panel asks (#7967).
  const pluginActions = usePluginActions();
  const handleSelect = useCallback(
    (plugin: InstalledPlugin) => selectPlugin(plugin.manifest.id),
    [selectPlugin]
  );
  // The detail panel says how the check went: it opens and checks (#7967).
  const handleCheckUpdate = useCallback(
    (plugin: InstalledPlugin) => {
      selectPlugin(plugin.manifest.id);
      const { checkForUpdates, checkIndexForUpdates } = usePluginUpdateStore.getState();
      void Promise.all([
        hasUpdateSource(plugin) ? checkForUpdates([plugin.manifest.id]) : null,
        checkIndexForUpdates(),
      ]);
    },
    [selectPlugin]
  );
  // Update to vX… runs the detail panel's Download & install… (#9307).
  const updateDownload = usePluginUpdateDownload();
  const { download } = updateDownload;
  const handleUpdate = useCallback(
    (plugin: InstalledPlugin) => {
      const { entries, indexOffers: offers } = usePluginUpdateStore.getState();
      const update = effectiveUpdate(entries, offers, plugin);
      if (update) void download(plugin, update);
    },
    [download]
  );
  // Settings… opens the plugin's own settings, as its page's button (#2000, #9307).
  const handleOpenPluginSettings = useCallback(
    (plugin: InstalledPlugin) =>
      openSettingsTab({ category: "plugins", pluginId: plugin.manifest.id }),
    [openSettingsTab]
  );
  // Enter shows the plugin; Delete uninstalls it, after asking. A plugin's
  // name is its manifest's, so there is no F2 (#7967).
  const nav = useFlatRovingNav<InstalledPlugin, HTMLElement>(
    filtered,
    (plugin) => plugin.manifest.name,
    handleSelect,
    { onDelete: (plugin) => pluginActions.requestUninstall(plugin) }
  );

  // The plugin index lives in Settings ▸ Plugins (#6476); land on its section
  // and load it, since this click already is the request to browse (#9848).
  const handleBrowse = useCallback(
    () =>
      openSettingsTab({ category: "plugins", section: PLUGIN_BROWSE_ANCHOR, browsePlugins: true }),
    [openSettingsTab]
  );

  // A blocked plugin's fix opens its switch or trust step there (#9055).
  const handleOpenSettings = useCallback(
    (section: string) => openSettingsTab({ category: "plugins", section }),
    [openSettingsTab]
  );

  return (
    <div className="plugin-manager" data-testid="plugin-manager">
      {/* The one header order (#7904): toolbar, then search. Over an empty
          list the first-use state offers both ways in instead (#6476). */}
      {!empty && (
        <SidebarToolbar
          align="center"
          aria-label="Plugin actions"
          overflowLabel="More plugin actions"
          overflowTestId="plugin-toolbar-overflow"
          actions={[
            {
              id: "browse",
              label: "Browse plugins…",
              icon: <Store size={ICON_SIZE.sm} />,
              primary: true,
              onClick: handleBrowse,
              testId: "plugin-browse",
            },
            {
              id: "install",
              label: "Install from file…",
              icon: <FileUp size={ICON_SIZE.sm} />,
              onClick: () => void handlePickFile(),
              testId: "plugin-install-from-file",
            },
            // Every installed plugin can be checked: its own `updateUrl`
            // and/or the plugin index.
            {
              id: "updates",
              label: "Check for updates",
              icon: <RefreshCw size={ICON_SIZE.sm} />,
              disabled: checkingAll,
              onClick: () => void handleCheckUpdates(),
              testId: "plugin-check-updates",
            },
          ]}
        />
      )}
      <SidebarSearch
        things="plugins"
        hasItems={!empty}
        value={query}
        onValueChange={setQuery}
        matchCount={countLabel}
        countTestId="plugin-search-count"
        nothingMatches={!empty && filtered.length === 0}
        noResultsTestId="plugin-list-no-results"
        noResultsClearTestId="plugin-clear-search"
        data-testid="plugin-search"
        // Enter shows the top hit, the same as Enter on its row (#8576).
        onActivateTopHit={() => filtered[0] && handleSelect(filtered[0])}
      />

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
            {/* One list, no sections: no section header, as Recent and
                Workspaces show theirs (#8162). A search that hides every
                plugin shows the search's no-results block (#8175). */}
            {filtered.length > 0 && (
              // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys
              <div
                className="plugin-manager__rows"
                role="tree"
                aria-label="Installed plugins"
                onKeyDown={nav.onKeyDown}
                data-testid="plugin-rows"
              >
                {filtered.map((plugin, index) => {
                  // The detail panel shown is the selection, not the roving row (#8143).
                  const { selected: _picked, ...rovingProps } = nav.getRowProps(index);
                  return (
                    <PluginRow
                      key={plugin.manifest.id}
                      plugin={plugin}
                      frontendPluginsEnabled={frontendPluginsEnabled}
                      offReason={autoDisabledReason(plugin, sandbox.plugins[plugin.manifest.id])}
                      selected={plugin.manifest.id === selectedPluginId}
                      siblings={names}
                      updateVersion={
                        effectiveUpdate(updateEntries, indexOffers, plugin)?.version ?? null
                      }
                      updateCheckError={updateCheckError(updateEntries, plugin)}
                      onSelect={handleSelect}
                      onEnable={pluginActions.enable}
                      onDisable={pluginActions.requestDisable}
                      onCheckUpdate={handleCheckUpdate}
                      onUpdate={handleUpdate}
                      onOpenPluginSettings={handleOpenPluginSettings}
                      onUninstall={pluginActions.requestUninstall}
                      onOpenSettings={handleOpenSettings}
                      rowProps={rovingProps}
                      searchHit={hitOf(plugin)}
                    />
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {pluginActions.dialogs}
      {updateDownload.dialog}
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
