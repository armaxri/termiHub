import { Power, PowerOff, Settings2, Shield, SlidersHorizontal, Trash2 } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useAppStore } from "@/store/appStore";
import { t } from "@/i18n/catalog";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import type { PluginDetailMeta } from "@/types/terminal";
import {
  Badge,
  Button,
  Callout,
  Disclosure,
  StatusDot,
  EmptyState,
  type BadgeTone,
} from "@/components/ui";
import type { TreeRowMarkTone } from "@/components/Sidebar/TreeListRow";
import {
  permissionDescription,
  PERMISSION_LABELS,
  extensionPoints,
  hasSettings,
  pluginDotState,
  pluginGateWait,
  pluginGateWaitCopy,
  pluginCrashed,
  pluginOffReason,
  pluginStatusLabel,
  pluginTypeIcon,
  pluginTypeLabel,
} from "./pluginPresentation";
import { pluginStateMark } from "./pluginStateMark";
import { pluginErrorCopy } from "./pluginErrorCopy";
import { warningGlyph } from "@/components/Sidebar/wordMark";
import { pluginPlatformSupport } from "./pluginPlatforms";
import { PluginPlatformList } from "./PluginPlatformList";
import { PluginFilesystemPaths } from "./PluginFilesystemPaths";
import { describeConnectionPolicy } from "./pluginAccessDiff";
import { usePluginActions } from "./usePluginActions";
import { autoDisabledReason } from "@/components/Settings/nativePluginSandbox";
import { pluginGateSection } from "./pluginRowReason";
import { usePluginSandbox } from "@/store/usePluginSandbox";
import { lastPluginExitReason } from "@/components/Terminal/pluginExitCopy";
import { PluginUpdateSection } from "./PluginUpdateSection";
import { currentIndexOffer, usePluginUpdateStore } from "@/plugins/pluginUpdateStore";
import { usePluginHostPlatform } from "@/hooks/usePluginHostPlatform";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./Plugins.css";
import { revealSidebarView } from "@/services/sidebarFocus";

/**
 * The shared badge tone of a plugin's state pill, from its row mark's tone
 * (#9715, docs/design-system.md > Status badges): a failure or a crash is
 * `danger`, Blocked (held back, waiting on the user) is `warning`, Off is a
 * plain state (`neutral`). An On plugin's pill is `success`, with the running dot.
 */
const STATE_BADGE_TONE: Record<TreeRowMarkTone, BadgeTone> = {
  error: "danger",
  warning: "warning",
  success: "success",
  muted: "neutral",
  strong: "neutral",
  run: "accent",
};

/** Props for {@link PluginDetailPanel}. */
export interface PluginDetailPanelProps {
  /** Identifies which plugin to show; the live record is looked up by id. */
  meta: PluginDetailMeta;
  /** Whether this tab is the active, front-most tab (SplitView convention). */
  isVisible: boolean;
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
 * JavaScript plugin while frontend plugins are off — reads "Blocked" (#8200) with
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
 * Every state keeps one order (#9948): the header, then why the plugin is not
 * running (an error, a crash or host switch-off, a switch it waits for), then
 * the actions, then the description and the reference sections. So a crashed
 * plugin's reason and its Switch on stay in view in a small window, however
 * many platforms and permissions it lists.
 *
 * The plugin is looked up live from the store by {@link PluginDetailMeta.pluginId},
 * so enabling/disabling/uninstalling it (here or elsewhere) reflects immediately.
 */
export function PluginDetailPanel({ meta, isVisible }: PluginDetailPanelProps) {
  const plugin = useAppStore((s) => s.plugins.find((p) => p.manifest.id === meta.pluginId));
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const frontendPluginsEnabled = useProjectedSettings().frontendPluginsEnabled ?? false;

  // The same questions as the Plugins list's row menu and keys (#7967).
  const actions = usePluginActions();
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
              onClick={() => revealSidebarView("plugins")}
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

  const { manifest } = plugin;
  const gateWait = pluginGateWait(plugin, frontendPluginsEnabled);
  const state = gateWait ? "waiting" : plugin.state;
  const gateCopy = gateWait ? pluginGateWaitCopy(gateWait, manifest.name) : undefined;
  const dot = pluginDotState(state);
  const TypeIcon = pluginTypeIcon(manifest.extensions);
  const points = extensionPoints(manifest.extensions);
  const isError = dot === "error";
  // Why it failed, in plain words, with the host's raw text under Details (#9976).
  const failure = gateWait ? null : pluginErrorCopy(plugin);
  const isInvalidManifest = plugin.invalidManifest === true;
  // A JavaScript plugin waiting for the frontend switch is still switched on,
  // so it keeps its Disable button (#6922).
  const isEnabled = plugin.state === "active";
  const showSettings = hasSettings(manifest);
  const platforms = pluginPlatformSupport(manifest, hostPlatform);
  // Why the host turned the plugin off, e.g. "Switched off after 3 crashes"
  // (#6515) — the same reason Settings ▸ Plugins shows on its badge.
  // In the list's words: "Switched off after 3 crashes" (#8176).
  const disabledReason = isError
    ? undefined
    : pluginOffReason(autoDisabledReason(plugin, sandbox.plugins[manifest.id]));
  // Why it last crashed, e.g. "Plugin process exited with signal 11" (#8557):
  // the same line the session's crash strip shows, so the page explains a
  // crash-looping plugin as well as the strip before the user switches it on.
  const exitReason = disabledReason
    ? lastPluginExitReason(sandbox.plugins[manifest.id]?.process)
    : undefined;
  // The pill says the row's word: "Crashed" when the host switched it off (#8176).
  const crashed = pluginCrashed(state, disabledReason);
  // The row's mark (#8227): the pill and the banners draw its glyph and tone.
  const stateMark = pluginStateMark(state, {
    crashed,
    reason: disabledReason,
    held: gateCopy?.why,
  });
  const hasFilesystem = manifest.permissions.includes("filesystem");
  const filesystemPaths = hasFilesystem ? (manifest.filesystemPaths ?? []) : [];
  const filesystemReadPaths = hasFilesystem ? (manifest.filesystemReadPaths ?? []) : [];
  const declaresFolders = filesystemPaths.length + filesystemReadPaths.length > 0;
  const connectionPolicy = manifest.connectionPolicy
    ? describeConnectionPolicy(manifest.connectionPolicy)
    : undefined;
  const showConnectionPolicy =
    connectionPolicy !== undefined && connectionPolicy !== "host defaults";

  const requestDisable = () => actions.requestDisable(plugin);
  const enable = () => actions.enable(plugin);

  return (
    <div className="plugin-detail" data-testid="plugin-detail">
      <div className="plugin-detail__head">
        <div className={`plugin-detail__icon${isError ? " plugin-detail__icon--error" : ""}`}>
          <TypeIcon size={ICON_SIZE.lg} aria-hidden="true" />
        </div>
        <div>
          <div className="plugin-detail__name">
            {manifest.name}
            <Badge
              tone={stateMark ? STATE_BADGE_TONE[stateMark.mark.tone] : "success"}
              icon={stateMark ? stateMark.mark.children : <StatusDot tone="connected" ariaHidden />}
              data-testid="plugin-detail-status"
              data-state={stateMark?.kind ?? "on"}
            >
              {stateMark?.label ?? pluginStatusLabel(state, crashed)}
            </Badge>
          </div>
          {isInvalidManifest ? (
            <InvalidManifestMeta version={manifest.version} author={manifest.author} />
          ) : (
            <div className="plugin-detail__meta">
              v{manifest.version} · by {manifest.author} · {pluginTypeLabel(manifest.extensions)}
            </div>
          )}
        </div>
      </div>

      {failure && (
        <Callout
          tone="danger"
          icon={stateMark?.glyph}
          iconTestId="plugin-detail-error-icon"
          className="plugin-detail__callout"
          data-testid="plugin-detail-error"
          data-kind={failure.kind}
        >
          {/* Plain words first, the row's lead (#9976); the raw text is for plugin authors. */}
          <p data-testid="plugin-detail-error-summary">
            {failure.lead} {failure.nextStep}
          </p>
          {failure.details && (
            <Disclosure
              className="plugin-detail__error-details"
              summary="Details"
              data-testid="plugin-detail-error-details"
            >
              <code className="plugin-detail__error-raw">{failure.details}</code>
            </Disclosure>
          )}
        </Callout>
      )}

      {gateWait && gateCopy && (
        <Callout
          tone="warning"
          role="status"
          icon={stateMark?.glyph}
          iconTestId="plugin-detail-gate-wait-icon"
          className="plugin-detail__callout"
          data-testid="plugin-detail-gate-wait"
          data-gate={gateWait}
        >
          {gateCopy.reason}
        </Callout>
      )}

      {disabledReason && (
        <Callout
          // A crash is a failure (#8286): its callout takes the failure's red.
          tone={stateMark?.kind === "crashed" ? "danger" : "warning"}
          role="status"
          icon={stateMark?.glyph ?? warningGlyph()}
          iconTestId="plugin-detail-disabled-reason-icon"
          className="plugin-detail__callout"
          data-testid="plugin-detail-disabled-reason"
        >
          <p>{disabledReason}</p>
          {exitReason && (
            <p data-testid="plugin-detail-disabled-reason-exit">Last exit: {exitReason}</p>
          )}
        </Callout>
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
                  section: pluginGateSection(gateWait, manifest.id),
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
                icon={<PowerOff size={ICON_SIZE.sm} />}
                onClick={requestDisable}
                data-testid="plugin-action-disable"
              >
                {t("plugin.menu.switchOff")}
              </Button>
            )}
          </>
        ) : isError ? (
          <Button
            variant="primary"
            icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
            onClick={enable}
            data-testid="plugin-action-retry"
          >
            Retry
          </Button>
        ) : isEnabled ? (
          <Button
            variant="secondary"
            icon={<PowerOff size={ICON_SIZE.sm} />}
            onClick={requestDisable}
            data-testid="plugin-action-disable"
          >
            {t("plugin.menu.switchOff")}
          </Button>
        ) : (
          <Button
            variant="primary"
            icon={<Power size={ICON_SIZE.sm} />}
            onClick={enable}
            data-testid="plugin-action-enable"
          >
            {t("plugin.menu.switchOn")}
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
          onClick={() => actions.requestUninstall(plugin)}
          data-testid="plugin-action-uninstall"
        >
          Uninstall
        </Button>
      </div>

      {manifest.description && <p className="plugin-detail__desc">{manifest.description}</p>}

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
        <div className="plugin-detail__block" data-testid="plugin-detail-permissions">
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

      {actions.dialogs}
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
