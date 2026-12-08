import { useCallback, useState } from "react";
import { RotateCcw, ShieldAlert, ShieldCheck, ShieldX } from "lucide-react";
import { Button, ConfirmDialog, Tooltip } from "@/components/ui";
import { rowTooltipDescription } from "@/components/SidebarListItem/rowTooltip";
import { pluginRowTooltip } from "@/components/Plugins/pluginPresentation";
import type { PluginSandboxStatus, PluginSandboxView } from "@/store/pluginSandboxBridge";
import type { InstalledPlugin } from "@/types/plugin";
import type { NativeAckInfo } from "@/types/generated/NativeAckInfo";
import { NativePluginSandboxStatus } from "./NativePluginSandboxStatus";
import { nativePluginTrustAnchor } from "./settingsAnchors";
import { accessChips, isolationBadge, layerName, missingLayerWarning } from "./nativePluginSandbox";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * Whether a native plugin was built for an ABI that predates the build-toolchain
 * record (native ABI 1.0, #3576). termiHub cannot verify such a plugin's
 * compiler, so it loads only when the user explicitly accepts that when trusting
 * it. The manifest `apiVersion` is a host-checked mirror of the library's ABI.
 */
export function predatesToolchainRecord(plugin: InstalledPlugin): boolean {
  const [major, minor] = plugin.manifest.apiVersion.split(".").map(Number);
  return major === 1 && minor === 0;
}

/**
 * Why a recorded acknowledgement no longer covers the installed plugin
 * (#4294), or `undefined` when it does (or there is none). The host refuses a
 * stale one, so the row must never call such a plugin trusted.
 */
export function staleAckReason(ack: NativeAckInfo | undefined): string | undefined {
  switch (ack?.state) {
    case undefined:
    case "current":
      return undefined;
    case "accessChanged":
      return ack.addedAccess.length > 0
        ? `Permissions changed — review. This version asks for access you have not approved: ${ack.addedAccess.join(", ")}.`
        : "Permissions changed — review. This version asks for different access than you approved.";
    case "accessNotRecorded":
      return "Permissions changed — review. termiHub now records the access you approve; check what this plugin can reach and trust it again.";
    case "libraryChanged":
      return "The plugin changed since you trusted it. Trust the new build to load it.";
    case "unavailable":
      return "termiHub cannot read this plugin's library or manifest, so it does not load.";
  }
}

/** "1 open session" / "3 open sessions" — for the session-ending confirmations (#4379). */
export function openSessionsLabel(count: number): string {
  return `${count} open session${count === 1 ? "" : "s"}`;
}

/** Props for {@link NativePluginRow}. */
export interface NativePluginRowProps {
  plugin: InstalledPlugin;
  /** The recorded trust acknowledgement, if any. */
  ack: NativeAckInfo | undefined;
  /** Whether native plugins are enabled globally. */
  nativeEnabled: boolean;
  /** The `plugin-sandbox` region view. */
  sandbox: PluginSandboxView;
  /** Trust and load (`acceptUnverifiedToolchain` for an ABI 1.0 plugin). */
  onTrust: (plugin: InstalledPlugin, acceptUnverifiedToolchain: boolean) => Promise<void>;
  /** Accept reduced isolation for this exact library and load it. */
  onAcceptReducedIsolation: (plugin: InstalledPlugin, legacyAbi: boolean) => Promise<void>;
  /** Restart a running plugin, or re-enable one disabled after crashes. */
  onRestart: (plugin: InstalledPlugin, reenable: boolean) => Promise<void>;
  /** Revoke trust (unloads immediately). */
  onRevoke: (plugin: InstalledPlugin) => Promise<void>;
}

/**
 * One row of Settings → Plugins → Native plugins (concept
 * `plugin-os-sandbox.html`, "UI Interface"): name and the plugin's own short
 * description, a trust marker only when the plugin is not trusted (#5789; its
 * version, author and id are in the name's tooltip), the sandbox
 * status (isolation badge, process status, access chips) and the actions the
 * state allows — Trust & load, Load with reduced isolation…, Restart /
 * Re-enable and Revoke. Reduced isolation is a recorded, hash-bound choice
 * made in a confirmation dialog that names the missing layer.
 */
export function NativePluginRow({
  plugin,
  ack,
  nativeEnabled,
  sandbox,
  onTrust,
  onAcceptReducedIsolation,
  onRestart,
  onRevoke,
}: NativePluginRowProps) {
  const [confirmReduced, setConfirmReduced] = useState(false);
  const [reviewAccess, setReviewAccess] = useState(false);
  // Restart and Revoke end the plugin's open sessions; with any open, the
  // action waits for this confirmation first (#4379).
  const [confirmEnd, setConfirmEnd] = useState<"restart" | "revoke" | null>(null);
  const id = plugin.manifest.id;
  const name = plugin.manifest.name;
  const legacyAbi = predatesToolchainRecord(plugin);
  // A stale acknowledgement — the library or the requested access changed, or
  // it predates access binding — is refused by the host (#4294), and so is a
  // 1.0 plugin trusted without the toolchain acceptance: both are offered for
  // (re-)trust, never shown as trusted.
  const staleReason = staleAckReason(ack);
  const stale = staleReason !== undefined;
  const accessStale = ack?.state === "accessChanged" || ack?.state === "accessNotRecorded";
  const isTrusted = ack !== undefined && !stale && (!legacyAbi || ack.unverifiedToolchainAccepted);
  const status: PluginSandboxStatus | undefined = sandbox.plugins[id];
  const badge = isolationBadge(plugin, status, isTrusted);
  const missing = status?.missing ?? [];
  const sessions = status?.process?.sessions ?? 0;
  // Per the list-row rule (#5789, docs/copy-style.md -> "List rows"): the
  // version and ids go in the tooltip; trust shows only when it needs
  // attention.
  const tooltip = pluginRowTooltip(plugin.manifest);
  const trustMarker = isTrusted ? null : stale ? "Needs re-approval" : "Not trusted";
  const description = plugin.manifest.description.trim();

  const handleConfirmReduced = useCallback(async () => {
    await onAcceptReducedIsolation(plugin, legacyAbi);
    setConfirmReduced(false);
  }, [onAcceptReducedIsolation, plugin, legacyAbi]);

  const handleConfirmReview = useCallback(async () => {
    await onTrust(plugin, legacyAbi);
    setReviewAccess(false);
  }, [onTrust, plugin, legacyAbi]);

  const handleConfirmEnd = useCallback(async () => {
    if (confirmEnd === "restart") await onRestart(plugin, false);
    else if (confirmEnd === "revoke") await onRevoke(plugin);
    setConfirmEnd(null);
  }, [confirmEnd, onRestart, onRevoke, plugin]);

  const trustAction = !isTrusted && ack?.state !== "unavailable" && (
    <Button
      variant="secondary"
      size="sm"
      icon={<ShieldCheck size={ICON_SIZE.sm} />}
      onClick={() => (accessStale ? setReviewAccess(true) : onTrust(plugin, legacyAbi))}
      disabled={!nativeEnabled}
      errorToast={false}
      aria-label={accessStale ? `Review permissions for ${name}` : `Trust ${name}`}
      data-testid={`native-plugin-trust-${id}`}
    >
      {accessStale
        ? "Permissions changed — review"
        : ack?.state === "libraryChanged"
          ? "Trust new build"
          : "Trust & load"}
    </Button>
  );
  const reducedAction = isTrusted && badge?.kind === "unavailable" && (
    <Button
      variant="secondary"
      size="sm"
      icon={<ShieldAlert size={ICON_SIZE.sm} />}
      onClick={() => setConfirmReduced(true)}
      disabled={!nativeEnabled}
      data-testid={`native-plugin-load-reduced-${id}`}
    >
      Load with reduced isolation…
    </Button>
  );
  const reenable = badge?.kind === "disabled";
  const restartAction = (reenable || status?.process?.state === "running") && (
    <Button
      variant="secondary"
      size="sm"
      icon={<RotateCcw size={ICON_SIZE.sm} />}
      onClick={() =>
        // Re-enable has no sessions to end: a disabled plugin is not running.
        !reenable && sessions > 0 ? setConfirmEnd("restart") : onRestart(plugin, reenable)
      }
      errorToast={false}
      aria-label={`${reenable ? "Re-enable" : "Restart"} ${name}`}
      data-testid={`native-plugin-restart-${id}`}
    >
      {reenable ? "Re-enable" : "Restart"}
    </Button>
  );
  const revokeAction = (isTrusted || stale) && (
    <Button
      variant="ghost"
      size="sm"
      icon={<ShieldX size={ICON_SIZE.sm} />}
      onClick={() => (sessions > 0 ? setConfirmEnd("revoke") : onRevoke(plugin))}
      errorToast={false}
      aria-label={`Revoke trust for ${name}`}
      data-testid={`native-plugin-revoke-${id}`}
    >
      Revoke
    </Button>
  );

  return (
    // eslint-disable-next-line jsx-a11y/role-supports-aria-props -- aria-description is an ARIA 1.3 global attribute the lint does not know yet; it carries the tooltip lines like every sidebar row (rowTooltipDescription)
    <li
      className="settings-panel__file-item native-plugin-row"
      data-testid={`native-plugin-row-${id}`}
      // A waiting plugin's detail tab links to this row (#6922).
      data-settings-anchor={nativePluginTrustAnchor(id)}
      aria-description={rowTooltipDescription(tooltip)}
    >
      <div className="native-plugin-row__main">
        <div>
          <Tooltip
            side="bottom"
            align="start"
            data-testid={`native-plugin-tooltip-${id}`}
            content={
              <span className="native-plugin-row__tooltip">
                {tooltip.map((line) => (
                  <span key={line}>{line}</span>
                ))}
              </span>
            }
          >
            <span className="settings-panel__subsection-title">{name}</span>
          </Tooltip>
          {trustMarker && (
            <>
              {" "}
              <span
                className="settings-panel__section-badge"
                data-testid={`native-plugin-trust-marker-${id}`}
              >
                · {trustMarker}
              </span>
            </>
          )}
        </div>
        {description && (
          <p
            className="settings-panel__description"
            data-testid={`native-plugin-description-${id}`}
          >
            {description}
          </p>
        )}
        {staleReason && (
          <p className="settings-panel__description" data-testid={`native-plugin-stale-${id}`}>
            {staleReason}
          </p>
        )}
        <NativePluginSandboxStatus plugin={plugin} badge={badge} status={status} />
        {legacyAbi && (
          <p
            className="settings-panel__description"
            data-testid={`native-plugin-toolchain-warning-${id}`}
          >
            Built for plugin ABI 1.0: termiHub cannot verify which compiler built it, and a
            mismatched build can crash termiHub. Trusting it also accepts this risk. Ask the author
            for a build for ABI 1.1 or later.
          </p>
        )}
      </div>
      <div className="native-plugin-row__actions">
        {trustAction}
        {reducedAction}
        {restartAction}
        {revokeAction}
      </div>
      <ConfirmDialog
        open={confirmReduced}
        variant="warn"
        title={`Load ${name} with reduced isolation?`}
        message={
          <>
            {missingLayerWarning(missing, status?.enforced ?? [])} The plugin can reach more of your
            system than a fully isolated plugin. termiHub remembers this choice for this exact
            plugin build only.
          </>
        }
        description={`Missing sandbox layers: ${missing.map(layerName).join(", ")}`}
        confirmLabel="Load with reduced isolation"
        confirmVariant="primary"
        confirmIcon={<ShieldAlert size={ICON_SIZE.sm} />}
        confirmErrorToast={false}
        confirmOnEnter={false}
        onConfirm={handleConfirmReduced}
        onCancel={() => setConfirmReduced(false)}
        testIdBase={`native-plugin-reduced-${id}`}
        data-testid={`native-plugin-reduced-dialog-${id}`}
      />
      <ConfirmDialog
        open={confirmEnd !== null}
        variant="warn"
        title={confirmEnd === "revoke" ? `Revoke trust for ${name}?` : `Restart ${name}?`}
        message={`This ends its ${openSessionsLabel(sessions)}.`}
        confirmLabel={confirmEnd === "revoke" ? "Revoke" : "Restart"}
        confirmVariant="danger"
        confirmIcon={
          confirmEnd === "revoke" ? (
            <ShieldX size={ICON_SIZE.sm} />
          ) : (
            <RotateCcw size={ICON_SIZE.sm} />
          )
        }
        confirmErrorToast={false}
        onConfirm={handleConfirmEnd}
        onCancel={() => setConfirmEnd(null)}
        testIdBase={`native-plugin-end-sessions-${id}`}
        data-testid={`native-plugin-end-sessions-dialog-${id}`}
      />
      <ConfirmDialog
        open={reviewAccess}
        variant="warn"
        title={`Review the access ${name} asks for`}
        message={
          (ack?.state === "accessChanged" && ack.addedAccess.length > 0
            ? `New since you approved it: ${ack.addedAccess.join(", ")}. `
            : "What you approved earlier no longer matches this plugin. ") +
          "Trusting it again lets it use:"
        }
        confirmLabel="Trust & load"
        confirmVariant="primary"
        confirmIcon={<ShieldCheck size={ICON_SIZE.sm} />}
        confirmErrorToast={false}
        confirmOnEnter={false}
        onConfirm={handleConfirmReview}
        onCancel={() => setReviewAccess(false)}
        testIdBase={`native-plugin-review-${id}`}
        data-testid={`native-plugin-review-dialog-${id}`}
      >
        <ul
          className="native-plugin-review__access"
          data-testid={`native-plugin-review-access-${id}`}
        >
          {accessChips(plugin, status)
            .filter((chip) => !chip.denied)
            .map((chip) => (
              <li key={chip.id}>
                {chip.label}: {chip.rule}
              </li>
            ))}
        </ul>
      </ConfirmDialog>
    </li>
  );
}
