import { useCallback } from "react";
import { FileUp, Puzzle, RefreshCw, Store } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import type { InstalledPlugin } from "@/types/plugin";
import {
  BreakableToken,
  SidebarEmptyState,
  SidebarNoResults,
  SidebarSearch,
  StatusDot,
  Tooltip,
  toast,
} from "@/components/ui";
import { SidebarSectionHeader } from "@/components/Sidebar/SidebarSectionHeader";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { rowTooltipDescription } from "@/components/SidebarListItem/rowTooltip";
import { useListFilter, type ListFilterFields } from "@/hooks/useListFilter";
import {
  pluginDisplayState,
  pluginDotLabel,
  pluginDotState,
  pluginDotTone,
  pluginRowMarker,
  pluginRowTooltip,
  pluginTypeIcon,
  pluginTypeName,
} from "./pluginPresentation";
import { PluginInstallDialog } from "./PluginInstallDialog";
import { usePluginFileInstall } from "./usePluginFileInstall";
import "./Plugins.css";
import { PLUGIN_BROWSE_ANCHOR } from "@/components/Settings/settingsAnchors";
import {
  hasAvailableUpdate,
  hasUpdateSource,
  usePluginUpdateStore,
  type PluginUpdateEntry,
} from "@/plugins/pluginUpdateStore";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName } from "@/components/ui/TruncatedText";
import { rowClassName } from "@/components/ui/rowState";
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
 * when they share one and offers Retry. Each failed row also carries a red dot.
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

  const updateEntries = usePluginUpdateStore((s) => s.entries);
  const indexOffers = usePluginUpdateStore((s) => s.indexOffers);
  const checkingAll = usePluginUpdateStore((s) => s.checkingAll);

  const { pickFile: handlePickFile, pending, setPending } = usePluginFileInstall();

  const handleCheckUpdates = useCallback(() => checkAllPluginUpdates(), []);

  const { query, setQuery, filtered } = useListFilter(plugins, pluginNameFields);
  const empty = plugins.length === 0;

  // The plugin index lives in Settings ▸ Plugins (#6476); land on its section.
  const handleBrowse = useCallback(
    () => openSettingsTab({ category: "plugins", section: PLUGIN_BROWSE_ANCHOR }),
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
              shortLabel: "Browse…",
              icon: <Store size={ICON_SIZE.sm} />,
              primary: true,
              onClick: handleBrowse,
              testId: "plugin-browse",
            },
            {
              id: "install",
              label: "Install from file…",
              icon: <FileUp size={ICON_SIZE.sm} />,
              // Icons beside the labelled primary, so all three stay in reach
              // in a narrow sidebar; the tooltip names each.
              iconOnly: true,
              onClick: () => void handlePickFile(),
              testId: "plugin-install-from-file",
            },
            // Every installed plugin can be checked: its own `updateUrl`
            // and/or the plugin index.
            {
              id: "updates",
              label: "Check for updates",
              icon: <RefreshCw size={ICON_SIZE.sm} />,
              iconOnly: true,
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
        data-testid="plugin-search"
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
            <SidebarSectionHeader
              title="Installed"
              count={plugins.length}
              data-testid="plugin-installed-header"
            />
            {filtered.length === 0 ? (
              <SidebarNoResults
                things="plugins"
                query={query}
                onClear={() => setQuery("")}
                clearTestId="plugin-clear-search"
                data-testid="plugin-list-no-results"
              />
            ) : (
              filtered.map((plugin, _index, rows) => {
                const { manifest } = plugin;
                // A switched-on plugin held back by a switch or trust step
                // reads "Not running", not Error or Enabled (#6922).
                const state = pluginDisplayState(plugin, frontendPluginsEnabled);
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
                      className={`${rowClassName({ selected: isSelected })} plugin-row${
                        isSelected ? " plugin-row--selected" : ""
                      }${dot === "disabled" ? " plugin-row--disabled" : ""}`}
                      onClick={() => selectPlugin(manifest.id)}
                      aria-description={rowTooltipDescription(tooltip)}
                      data-testid={`plugin-row-${manifest.id}`}
                    >
                      {/* #5931: the dot and the type icon say what they mean on
                          hover and to a screen reader. */}
                      <StatusDot
                        tone={pluginDotTone(dot)}
                        hollow={dot === "waiting"}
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
                        // The same amber dot as every other update (#6901).
                        <StatusDot
                          tone="notice"
                          size="sm"
                          className="plugin-row__update"
                          label="Update available"
                          testId={`plugin-update-badge-${manifest.id}`}
                        />
                      )}
                      {updateCheckFailed(updateEntries, plugin) &&
                        !hasAvailableUpdate(updateEntries, plugin, indexOffers) && (
                          // A failed check is red, like every failure (#6901, #7160).
                          <StatusDot
                            tone="error"
                            size="sm"
                            className="plugin-row__update"
                            label="Update check failed"
                            title="Update check failed"
                            testId={`plugin-update-failed-${manifest.id}`}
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
