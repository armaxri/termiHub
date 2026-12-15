import { useState } from "react";
import {
  CircleAlert,
  Info,
  Power,
  Settings2,
  Shield,
  SlidersHorizontal,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import type { PluginDetailMeta } from "@/types/terminal";
import { Button, ConfirmDialog, StatusDot, EmptyState } from "@/components/ui";
import {
  permissionDescription,
  PERMISSION_LABELS,
  extensionPoints,
  hasSettings,
  pluginDotState,
  pluginGateWait,
  pluginGateWaitCopy,
  type PluginGateWait,
  pluginDotTone,
  pluginStatusLabel,
  pluginTypeIcon,
  pluginTypeLabel,
} from "./pluginPresentation";
import { pluginPlatformSupport } from "./pluginPlatforms";
import { PluginPlatformList } from "./PluginPlatformList";
import { PluginFilesystemPaths } from "./PluginFilesystemPaths";
import { describeConnectionPolicy } from "./pluginAccessDiff";
import {
  openSessionsText,
  uninstallMessage,
  usePluginOpenSessions,
  usePluginSavedConnections,
} from "./pluginSessionImpact";
import { autoDisabledReason } from "@/components/Settings/nativePluginSandbox";
import {
  FRONTEND_PLUGIN_GATE_ANCHOR,
  NATIVE_PLUGIN_GATE_ANCHOR,
  nativePluginTrustAnchor,
} from "@/components/Settings/settingsAnchors";
import { usePluginSandbox } from "@/store/usePluginSandbox";
import { PluginUpdateSection } from "./PluginUpdateSection";
import { currentIndexOffer, usePluginUpdateStore } from "@/plugins/pluginUpdateStore";
import { usePluginHostPlatform } from "@/hooks/usePluginHostPlatform";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./Plugins.css";

/** Props for {@link PluginDetailPanel}. */
export interface PluginDetailPanelProps {
  /** Identifies which plugin to show; the live record is looked up by id. */
  meta: PluginDetailMeta;
  /** Whether this tab is the active, front-most tab (SplitView convention). */
  isVisible: boolean;
}

/**
 * The Settings ▸ Plugins section a waiting plugin's button opens (#6922): the
 * native switch, the plugin's trust row, or the frontend switch.
 */
function gateWaitSection(wait: PluginGateWait, pluginId: string): string {
  switch (wait) {
    case "nativeOff":
      return NATIVE_PLUGIN_GATE_ANCHOR;
    case "nativeUntrusted":
      return nativePluginTrustAnchor(pluginId);
    case "frontendOff":
      return FRONTEND_PLUGIN_GATE_ANCHOR;
  }
}

/**
 * The plugin detail panel shown in the main area (#1997). Renders a plugin's
 * identity, extension points, supported platforms (native plugins, #3507),
 * requested permissions, and state-appropriate
 * actions: Enable/Disable, Retry (on error), Settings… (when the plugin declares
 * settings — deep-links into the Plugins settings category, #2000), and Uninstall.
 * Uninstall always confirms, naming the open sessions it ends and the saved
 * connections that stop working; Disable confirms when it would end open
 * sessions (#6924).
 *
 * A plugin held back by a Settings ▸ Plugins switch or trust step (#6922) —
 * a native plugin while native plugins are off or it is not trusted, or a
 * JavaScript plugin while frontend plugins are off — reads "Not running" with
 * the reason and a button that opens that switch or trust row, instead of a
 * red Error with a Retry that could only fail again. The panel never changes
 * the gate itself.
 *
 * A plugin whose `manifest.json` no longer validates (`invalidManifest`, #4392)
 * is listed under a placeholder manifest and can never be enabled, so the panel
 * shows only its name, whatever version/author could be read, the rejection
 * reason and Uninstall — no Retry, no empty meta fragments or Extension Points
 * (#4578).
 *
 * The plugin is looked up live from the store by {@link PluginDetailMeta.pluginId},
 * so enabling/disabling/uninstalling it (here or elsewhere) reflects immediately.
 */
export function PluginDetailPanel({ meta, isVisible }: PluginDetailPanelProps) {
  const plugin = useAppStore((s) => s.plugins.find((p) => p.manifest.id === meta.pluginId));
  const enablePlugin = useAppStore((s) => s.enablePlugin);
  const disablePlugin = useAppStore((s) => s.disablePlugin);
  const uninstallPlugin = useAppStore((s) => s.uninstallPlugin);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const setSidebarView = useAppStore((s) => s.setSidebarView);
  const frontendPluginsEnabled = useProjectedSettings().frontendPluginsEnabled ?? false;

  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const activeSessions = usePluginOpenSessions(plugin);
  const savedConnections = usePluginSavedConnections(plugin);
  const hostPlatform = usePluginHostPlatform();
  const sandbox = usePluginSandbox();
  const hasIndexOffer = usePluginUpdateStore((s) =>
    plugin ? currentIndexOffer(s.indexOffers, plugin) !== undefined : false
  );

  if (!isVisible) return null;

  if (!plugin) {
    return (
      <div className="plugin-detail" data-testid="plugin-detail">
        {/* Only a tab restored after the plugin was removed elsewhere lands
            here: an uninstall from this tab closes it (#7160). */}
        <EmptyState
          variant="card"
          title="This plugin is no longer installed."
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                const { sidebarView, sidebarCollapsed } = useAppStore.getState();
                // setSidebarView folds an open view, so only switch when needed.
                if (sidebarView !== "plugins" || sidebarCollapsed) setSidebarView("plugins");
              }}
              data-testid="plugin-detail-missing-show-plugins"
            >
              Show plugins
            </Button>
          }
          data-testid="plugin-detail-missing"
        />
      </div>
    );
  }

  const { manifest, errorMessage } = plugin;
  const gateWait = pluginGateWait(plugin, frontendPluginsEnabled);
  const state = gateWait ? "waiting" : plugin.state;
  const gateCopy = gateWait ? pluginGateWaitCopy(gateWait, manifest.name) : undefined;
  const dot = pluginDotState(state);
  const TypeIcon = pluginTypeIcon(manifest.extensions);
  const points = extensionPoints(manifest.extensions);
  const isError = dot === "error";
  const isInvalidManifest = plugin.invalidManifest === true;
  // A JavaScript plugin waiting for the frontend switch is still switched on,
  // so it keeps its Disable button (#6922).
  const isEnabled = plugin.state === "active";
  const showSettings = hasSettings(manifest);
  const platforms = pluginPlatformSupport(manifest, hostPlatform);
  // Why the host turned the plugin off, e.g. "Disabled after 3 crashes"
  // (#6515) — the same reason Settings ▸ Plugins shows on its badge.
  const disabledReason = isError
    ? undefined
    : autoDisabledReason(plugin, sandbox.plugins[manifest.id]);
  const hasFilesystem = manifest.permissions.includes("filesystem");
  const filesystemPaths = hasFilesystem ? (manifest.filesystemPaths ?? []) : [];
  const filesystemReadPaths = hasFilesystem ? (manifest.filesystemReadPaths ?? []) : [];
  const declaresFolders = filesystemPaths.length + filesystemReadPaths.length > 0;
  const connectionPolicy = manifest.connectionPolicy
    ? describeConnectionPolicy(manifest.connectionPolicy)
    : undefined;
  const showConnectionPolicy =
    connectionPolicy !== undefined && connectionPolicy !== "host defaults";

  // The confirm closes first (#7160): the uninstall then closes this tab, and
  // its confirmation toast must not land in the closing dialog's status line.
  // The loading toast shows the progress; a failure toasts its reason.
  const handleUninstall = () => {
    setConfirmUninstall(false);
    return withLoggedFallback(
      uninstallPlugin(manifest.id),
      undefined,
      "plugin_detail",
      "uninstall failed (the store toasted it)",
      "debug"
    );
  };
  // Disabling a terminal backend ends its open sessions, so ask first (#6924).
  const requestDisable = (): Promise<void> | void => {
    if (activeSessions > 0) {
      setConfirmDisable(true);
      return;
    }
    return disablePlugin(manifest.id);
  };
  const handleConfirmDisable = async () => {
    await disablePlugin(manifest.id);
    setConfirmDisable(false);
  };

  return (
    <div className="plugin-detail" data-testid="plugin-detail">
      <div className="plugin-detail__head">
        <div className={`plugin-detail__icon${isError ? " plugin-detail__icon--error" : ""}`}>
          <TypeIcon size={ICON_SIZE.lg} aria-hidden="true" />
        </div>
        <div>
          <div className="plugin-detail__name">
            {manifest.name}
            <span
              className={`plugin-detail__status plugin-detail__status--${dot}`}
              data-testid="plugin-detail-status"
            >
              <StatusDot tone={pluginDotTone(dot)} hollow={dot === "waiting"} ariaHidden />
              {pluginStatusLabel(state)}
            </span>
          </div>
          {isInvalidManifest ? (
            <InvalidManifestMeta version={manifest.version} author={manifest.author} />
          ) : (
            <div className="plugin-detail__meta">
              v{manifest.version} · by {manifest.author} ·{" "}
              <code>{pluginTypeLabel(manifest.extensions)}</code>
            </div>
          )}
        </div>
      </div>

      {manifest.description && <p className="plugin-detail__desc">{manifest.description}</p>}

      {isError && errorMessage && (
        <div className="plugin-detail__error" data-testid="plugin-detail-error">
          <CircleAlert className="plugin-detail__error-icon" aria-hidden="true" />
          <div>
            {errorMessage}
            {isInvalidManifest && (
              <div data-testid="plugin-detail-invalid-hint">
                This plugin's manifest is invalid, so it cannot be enabled. Uninstall it or install
                a fixed version.
              </div>
            )}
          </div>
        </div>
      )}

      {gateWait && gateCopy && (
        <div
          className="plugin-detail__notice plugin-detail__notice--info"
          role="status"
          data-testid="plugin-detail-gate-wait"
          data-gate={gateWait}
        >
          <Info className="plugin-detail__notice-icon" aria-hidden="true" />
          <div>{gateCopy.reason}</div>
        </div>
      )}

      {!isInvalidManifest && (
        <div className="plugin-detail__block" data-testid="plugin-detail-extension-points">
          <div className="ui-section-label plugin-detail__section-title">Extension points</div>
          <div className="plugin-detail__list">
            {points.map((point) => {
              const Icon = point.icon;
              return (
                <div className="plugin-detail__item" key={point.key}>
                  <Icon className="plugin-detail__item-icon" aria-hidden="true" />
                  <span>
                    {point.label}
                    {point.detail && (
                      <>
                        {" — "}
                        <code>{point.detail}</code>
                      </>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {platforms && (
        <div className="plugin-detail__block">
          <div className="ui-section-label plugin-detail__section-title">Supported platforms</div>
          <PluginPlatformList entries={platforms} testIdBase="plugin-detail" />
        </div>
      )}

      {manifest.permissions.length > 0 && (
        <div className="plugin-detail__block">
          <div className="ui-section-label plugin-detail__section-title">Permissions</div>
          <div className="plugin-detail__list">
            {manifest.permissions.map((perm) => (
              <div
                className={`plugin-detail__item${
                  perm === "filesystem" && declaresFolders ? " plugin-detail__item--top" : ""
                }`}
                key={perm}
              >
                <Shield
                  className="plugin-detail__item-icon plugin-detail__item-icon--perm"
                  aria-hidden="true"
                />
                <div>
                  <span className="plugin-detail__item-name">{PERMISSION_LABELS[perm]}</span>{" "}
                  <span className="plugin-detail__item-desc">
                    — {permissionDescription(perm, manifest)}
                  </span>
                  {perm === "filesystem" && declaresFolders && (
                    <PluginFilesystemPaths
                      paths={filesystemPaths}
                      readOnlyPaths={filesystemReadPaths}
                      resolved={plugin.resolvedFilesystemPaths}
                      testId="plugin-detail-filesystem-paths"
                    />
                  )}
                </div>
              </div>
            ))}
            {showConnectionPolicy && (
              <div className="plugin-detail__item" data-testid="plugin-detail-connection-policy">
                <Shield
                  className="plugin-detail__item-icon plugin-detail__item-icon--perm"
                  aria-hidden="true"
                />
                <div>
                  <span className="plugin-detail__item-name">Connections</span>{" "}
                  <span className="plugin-detail__item-desc">— {connectionPolicy}</span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {(manifest.updateUrl || hasIndexOffer) && <PluginUpdateSection plugin={plugin} />}

      {disabledReason && (
        <div
          className="plugin-detail__notice"
          role="status"
          data-testid="plugin-detail-disabled-reason"
        >
          <TriangleAlert className="plugin-detail__notice-icon" aria-hidden="true" />
          <div>{disabledReason}</div>
        </div>
      )}

      <div className="plugin-detail__actions">
        {isInvalidManifest ? null : gateWait && gateCopy ? (
          <>
            <Button
              variant="primary"
              icon={<Settings2 size={ICON_SIZE.sm} />}
              onClick={() =>
                openSettingsTab({
                  category: "plugins",
                  section: gateWaitSection(gateWait, manifest.id),
                })
              }
              data-testid="plugin-action-open-gate"
            >
              {gateCopy.action}
            </Button>
            {/* A JavaScript plugin waiting for the frontend switch is still switched on. */}
            {isEnabled && (
              <Button
                variant="secondary"
                icon={<Power size={ICON_SIZE.sm} />}
                onClick={requestDisable}
                data-testid="plugin-action-disable"
              >
                Disable
              </Button>
            )}
          </>
        ) : isError ? (
          <Button
            variant="primary"
            icon={<Power size={ICON_SIZE.sm} />}
            onClick={() => enablePlugin(manifest.id)}
            data-testid="plugin-action-retry"
          >
            Retry
          </Button>
        ) : isEnabled ? (
          <Button
            variant="secondary"
            icon={<Power size={ICON_SIZE.sm} />}
            onClick={requestDisable}
            data-testid="plugin-action-disable"
          >
            Disable
          </Button>
        ) : (
          <Button
            variant="primary"
            icon={<Power size={ICON_SIZE.sm} />}
            onClick={() => enablePlugin(manifest.id)}
            data-testid="plugin-action-enable"
          >
            Enable
          </Button>
        )}

        {showSettings && (
          <Button
            variant="secondary"
            icon={<SlidersHorizontal size={ICON_SIZE.sm} />}
            onClick={() => openSettingsTab({ category: "plugins", pluginId: manifest.id })}
            data-testid="plugin-action-settings"
          >
            Settings…
          </Button>
        )}

        <Button
          variant="danger"
          icon={<Trash2 size={ICON_SIZE.sm} />}
          onClick={() => setConfirmUninstall(true)}
          data-testid="plugin-action-uninstall"
        >
          Uninstall
        </Button>
      </div>

      <ConfirmDialog
        open={confirmUninstall}
        title={`Uninstall ${manifest.name}?`}
        variant="danger"
        confirmLabel="Uninstall"
        message={uninstallMessage(activeSessions, savedConnections)}
        confirmErrorToast={false}
        onConfirm={handleUninstall}
        onCancel={() => setConfirmUninstall(false)}
        testIdBase="plugin-uninstall"
      />

      <ConfirmDialog
        open={confirmDisable}
        title={`Disable ${manifest.name}?`}
        variant="warn"
        confirmLabel="Disable"
        message={`This ends its ${openSessionsText(activeSessions)}.`}
        confirmErrorToast={false}
        onConfirm={handleConfirmDisable}
        onCancel={() => setConfirmDisable(false)}
        testIdBase="plugin-disable"
      />
    </div>
  );
}

/**
 * The meta line for an invalid-manifest plugin (#4578): only the version and
 * author that could be read leniently from the rejected manifest, omitting
 * empty fragments (and the meaningless type label) instead of rendering
 * `v · by  · plugin`. Renders nothing when neither is known.
 */
function InvalidManifestMeta({ version, author }: { version: string; author: string }) {
  const parts: string[] = [];
  if (version) parts.push(`v${version}`);
  if (author) parts.push(`by ${author}`);
  if (parts.length === 0) return null;
  return (
    <div className="plugin-detail__meta" data-testid="plugin-detail-meta">
      {parts.join(" · ")}
    </div>
  );
}
