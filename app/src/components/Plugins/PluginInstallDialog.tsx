import { useState } from "react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Braces, Cpu, MonitorX, Package, PowerOff, ShieldAlert } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import type {
  PluginAccessDiff,
  PluginInstallConfirmations,
  PluginInstallPendingConfirmation,
  PluginManifest,
  PluginTrustInfo,
  RefusedFilesystemPath,
  ResolvedFilesystemPath,
} from "@/types/plugin";
import { BreakableToken, Button, Checkbox, Modal } from "@/components/ui";
import {
  FRONTEND_PLUGIN_RISK_DESCRIPTION,
  FRONTEND_PLUGIN_RISK_TITLE,
  permissionDescription,
  PERMISSION_LABELS,
  pluginHasNativeCode,
  pluginInstallGateNote,
  pluginNoPermissionsText,
  pluginPermissionsHeading,
  pluginRunsJavaScript,
  pluginTypeLabel,
  trustBanner,
} from "./pluginPresentation";
import { platformLabel, pluginPlatformSupport } from "./pluginPlatforms";
import { PluginAccessDiffSection } from "./PluginAccessDiffSection";
import { PluginFilesystemPaths } from "./PluginFilesystemPaths";
import { PluginPlatformList } from "./PluginPlatformList";
import { PluginRefusedPaths } from "./PluginRefusedPaths";
import { PluginSignerChangeDialog } from "./PluginSignerChangeDialog";
import { PluginVersionChangeDialog } from "./PluginVersionChangeDialog";
import { openSessionsText, usePluginOpenSessions } from "./pluginSessionImpact";
import { getBasename } from "@/utils/paths";
import "./Plugins.css";

/** Props for {@link PluginInstallDialog}. */
export interface PluginInstallDialogProps {
  /** Absolute path to the validated `.termihub-plugin` package. */
  filePath: string;
  /** The manifest parsed from the package by `preview_plugin`. */
  manifest: PluginManifest;
  /** The package's assessed trust (from `assess_plugin_trust`). */
  trust: PluginTrustInfo;
  /**
   * This computer's Rust target triple (from `preview_plugin`), used to mark
   * "this computer" in the supported-platform list. `null`/omitted when unknown.
   */
  hostPlatform?: string | null;
  /**
   * Whether the package ships a native library for this computer.
   * When `false` the dialog explains why it cannot be installed, lists the
   * platforms it does support, and offers no install action. Defaults to `true`.
   */
  platformSupported?: boolean;
  /**
   * The manifest's `${home}`/`${config}` folders with what each resolves to on
   * this computer (from `preview_plugin`, #4533), shown next to the declared
   * form so the user consents to the real folder.
   */
  resolvedFilesystemPaths?: ResolvedFilesystemPath[];
  /**
   * Declared folders termiHub refuses on this computer, each with the reason
   * (from `preview_plugin`, #7699). When any is present the dialog says the
   * plugin cannot be installed, lists them, and offers no install action.
   */
  refusedFilesystemPaths?: RefusedFilesystemPath[];
  /**
   * The installed copy's version when the package would replace it — an update,
   * downgrade or re-install (from `preview_plugin`, #4418).
   */
  installedVersion?: string;
  /**
   * What the package changes in the access the installed copy requests (from
   * `preview_plugin`, #4418). Shown as an "asks for more access" banner with
   * the added access, plus a secondary list of what it no longer requests.
   */
  accessDiff?: PluginAccessDiff;
  /** Called after a successful install, or on cancel/close. */
  onClose: () => void;
}

/** The plugin's primary type in sentence case for the identity header (e.g. "Terminal backend"). */
function typeLabel(manifest: PluginManifest): string {
  const label = pluginTypeLabel(manifest.extensions);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * What confirming does to this computer (#6475): a fresh install, an update
 * (or downgrade, which the backend confirms separately) of an installed copy,
 * or a reinstall of the same version.
 */
export type PluginInstallKind = "install" | "update" | "reinstall";

/** Classify the install from the installed copy's version, if any. */
export function pluginInstallKind(
  installedVersion: string | undefined,
  incomingVersion: string
): PluginInstallKind {
  if (installedVersion === undefined) return "install";
  return installedVersion === incomingVersion ? "reinstall" : "update";
}

const KIND_VERB: Record<PluginInstallKind, { verb: string; gerund: string }> = {
  install: { verb: "install", gerund: "installing" },
  update: { verb: "update", gerund: "updating" },
  reinstall: { verb: "reinstall", gerund: "reinstalling" },
};

/** Capitalize the first letter, for a verb that starts a label. */
function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The primary-button label for a given trust level, trust-checkbox state and
 * install kind (#6475). Each label names its effect on its own, so it reads
 * right without looking at the "Trust this publisher" checkbox.
 */
export function installButtonLabel(
  level: PluginTrustInfo["level"],
  trustPublisher: boolean,
  kind: PluginInstallKind = "install"
): string {
  const { verb } = KIND_VERB[kind];
  switch (level) {
    case "verified":
      return capitalize(verb);
    case "signed":
      return trustPublisher
        ? `Trust publisher and ${verb}`
        : `${capitalize(verb)} without trusting publisher`;
    case "untrusted":
      return `${capitalize(verb)} anyway`;
    case "tampered":
      return "Close";
  }
}

/**
 * Install-from-file confirmation dialog (#1997, code-signing #2036). Renders on
 * the shared Modal overlay after a package is picked, validated, and its trust
 * assessed: a four-state **provenance banner** (verified / signed / unsigned /
 * tampered), the parsed manifest, and the Requested Permissions list.
 *
 * The banner and footer are driven by {@link PluginTrustInfo}: a verified
 * publisher installs with no risk gate; a signed-but-unknown key offers a
 * "Trust this publisher" checkbox (trust-on-first-use); an unsigned package
 * keeps the untrusted-source acknowledgement; a tampered package is hard-blocked
 * with no install action.
 *
 * When the package would replace an installed plugin with an older version, a
 * different build of the same version, or an uncomparable version, the backend
 * refuses and the dialog swaps to a {@link PluginVersionChangeDialog}; only an
 * explicit confirmation there re-issues the install.
 *
 * When the package is signed by a different key than the installed copy, is
 * unsigned where the installed copy was signed, or the installed copy's signer
 * is unknown, the backend refuses and the dialog swaps to a danger-styled
 * {@link PluginSignerChangeDialog} showing both fingerprints (#3489). If the
 * same install is also a downgrade / rebuild, that dialog covers both, and its
 * single explicit confirmation re-issues the install with both flags. This
 * applies equally to manual installs and to update-check installs, which hand
 * the downloaded package to this dialog.
 *
 * On an update or re-install the dialog also shows the access diff against the
 * installed copy (#4418): what the package asks for that the installed version
 * did not, and what it no longer requests.
 *
 * Layout (#6475): the plugin's identity (name, version or from → to, publisher,
 * type, file) comes first, for every trust level, so the user knows which
 * plugin the trust decision is about. The call-outs follow as one block in
 * priority order: added access (the strongest), provenance with the trust
 * checkbox, the JavaScript warning, then the neutral sandbox note.
 *
 * A plugin that will not run straight after install says so (#6922): a native
 * plugin waits for the native switch and its trust step, a JavaScript plugin
 * for the frontend switch while that is off.
 *
 * A JavaScript plugin gets its own warning call-out (#6923): its code runs
 * inside termiHub with only weak isolation, so the permission list is what it
 * says it uses, not a limit on what it can reach.
 *
 * Replacing an installed copy says what it does to it (#6924): an update ends
 * the plugin's open sessions (the new version is loaded in place of the
 * running one), and a disabled plugin stays disabled — the backend keeps its
 * enabled flag, and the dialog does not enable it afterwards. If enabling
 * fails after a successful install, the dialog closes and selects the plugin,
 * whose detail tab shows the error, instead of offering to install again.
 */
export function PluginInstallDialog({
  filePath,
  manifest,
  trust,
  hostPlatform = null,
  platformSupported = true,
  resolvedFilesystemPaths,
  refusedFilesystemPaths = [],
  installedVersion,
  accessDiff,
  onClose,
}: PluginInstallDialogProps) {
  const installPlugin = useAppStore((s) => s.installPlugin);
  const enablePlugin = useAppStore((s) => s.enablePlugin);
  const selectPlugin = useAppStore((s) => s.selectPlugin);
  const frontendPluginsEnabled = useProjectedSettings().frontendPluginsEnabled ?? false;
  // The installed copy this package replaces, if any (#6924).
  const replaced = useAppStore((s) =>
    installedVersion === undefined
      ? undefined
      : s.plugins.find((p) => p.manifest.id === manifest.id)
  );
  const openSessions = usePluginOpenSessions(replaced);

  const [trustPublisher, setTrustPublisher] = useState(false);
  const [pending, setPending] = useState<PluginInstallPendingConfirmation | null>(null);

  const banner = trustBanner(trust);
  const BannerIcon = banner.icon;
  const unavailable = !platformSupported;
  // A refused folder would stop the plugin loading, so it cannot be approved (#7699).
  const refused = refusedFilesystemPaths.length > 0;
  const blocked = trust.isBlocked || unavailable || refused;
  const isNative = pluginHasNativeCode(manifest.extensions);
  const runsJavaScript = pluginRunsJavaScript(manifest.extensions);
  const gateNote = pluginInstallGateNote(manifest.extensions, frontendPluginsEnabled);
  const platforms = pluginPlatformSupport(manifest, hostPlatform);
  const kind = pluginInstallKind(installedVersion, manifest.version);
  const { verb, gerund } = KIND_VERB[kind];
  const versionText =
    installedVersion !== undefined && installedVersion !== manifest.version
      ? `${installedVersion} → ${manifest.version}`
      : manifest.version;
  // A disabled plugin stays disabled through an update (#6924).
  const staysDisabled = replaced?.state === "disabled";

  const runInstall = async (confirmations: PluginInstallConfirmations) => {
    // installPlugin / enablePlugin own their own pending → success/error toasts
    // and re-throw on failure, so the async Button keeps the dialog open (and
    // shows the error) when the install fails. `acceptUntrusted` acknowledges an
    // unsigned package's risk; `trustPublisher` pins a signed key on first use.
    const acceptUntrusted = trust.level === "untrusted";
    const doTrust = trust.level === "signed" && trustPublisher;
    const next = await installPlugin(filePath, acceptUntrusted, doTrust, confirmations);
    if (next) {
      // Downgrade / rebuild and/or publisher-key change: nothing was installed;
      // ask first. Confirmations already given stay given on the re-issue.
      setPending(next);
      return;
    }
    if (!staysDisabled) {
      try {
        await enablePlugin(manifest.id);
      } catch {
        // Installed, but it did not start: enablePlugin has toasted why. Close
        // and show the plugin, whose detail tab carries the error and Retry —
        // the Install button here would only install it again (#6924).
      }
    }
    selectPlugin(manifest.id);
    onClose();
  };

  const handleInstall = () => runInstall({});

  if (pending?.signer) {
    // The signer confirmation also covers any version change shown with it.
    const confirmVersionChange = pending.version !== null;
    return (
      <PluginSignerChangeDialog
        signer={pending.signer}
        version={pending.version}
        onConfirm={() => runInstall({ confirmSignerChange: true, confirmVersionChange })}
        onCancel={onClose}
      />
    );
  }

  if (pending?.version) {
    return (
      <PluginVersionChangeDialog
        change={pending.version}
        onConfirm={() => runInstall({ confirmVersionChange: true })}
        onCancel={onClose}
      />
    );
  }

  return (
    <Modal
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={`${capitalize(verb)} ${manifest.name}`}
      description={`Review ${manifest.name} before ${gerund}`}
      data-testid="plugin-install-dialog"
      footer={
        blocked ? (
          <Button variant="primary" onClick={onClose} data-testid="plugin-install-close">
            Close
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} data-testid="plugin-install-cancel">
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={handleInstall}
              errorToast={false}
              data-testid="plugin-install-confirm"
            >
              {installButtonLabel(trust.level, trustPublisher, kind)}
            </Button>
          </>
        )
      }
    >
      <header className="plugin-install__identity" data-testid="plugin-install-identity">
        <Package className="plugin-install__identity-icon" aria-hidden="true" />
        <div className="plugin-install__identity-body">
          <div className="plugin-install__identity-line">
            <span className="plugin-install__identity-name" data-testid="plugin-install-name">
              {manifest.name}
            </span>
            <span className="plugin-install__identity-version" data-testid="plugin-install-version">
              {versionText}
            </span>
          </div>
          <div className="plugin-install__identity-sub" data-testid="plugin-install-publisher">
            by {manifest.author} · {typeLabel(manifest)}
          </div>
          <div className="plugin-install__file" data-testid="plugin-install-file">
            <BreakableToken text={getBasename(filePath)} />
          </div>
        </div>
      </header>

      {unavailable && (
        <div
          className="plugin-install__banner plugin-install__banner--danger"
          data-testid="plugin-install-platform-unavailable"
        >
          <MonitorX className="plugin-install__banner-icon" aria-hidden="true" />
          <div>
            <span className="plugin-install__banner-title">Not available for this computer</span>{" "}
            <span className="plugin-install__banner-desc">
              — {manifest.name} ships its native code only for the platforms listed below
              {hostPlatform ? `, not for ${platformLabel(hostPlatform)}` : ""}. It cannot be
              installed here; ask the publisher for a build for this computer.
            </span>
          </div>
        </div>
      )}

      {refused && (
        <PluginRefusedPaths
          pluginName={manifest.name}
          refused={refusedFilesystemPaths}
          resolved={resolvedFilesystemPaths}
        />
      )}

      {unavailable && platforms && (
        <>
          <div className="ui-section-label plugin-install__perm-title">Supported platforms</div>
          <PluginPlatformList entries={platforms} testIdBase="plugin-install" />
        </>
      )}

      <div className="plugin-install__callouts" data-testid="plugin-install-callouts">
        {!blocked && accessDiff && installedVersion !== undefined && (
          <PluginAccessDiffSection
            diff={accessDiff}
            installedVersion={installedVersion}
            incomingVersion={manifest.version}
          />
        )}

        {!unavailable && (
          <div
            className={`plugin-install__banner plugin-install__banner--${banner.tone}`}
            data-testid={`plugin-install-trust-${trust.level}`}
          >
            <BannerIcon className="plugin-install__banner-icon" aria-hidden="true" />
            <div>
              <span className="plugin-install__banner-title">{banner.title}</span>{" "}
              <span className="plugin-install__banner-desc">— {banner.description}</span>
              {trust.level === "signed" && (
                <label className="plugin-install__trust-check" htmlFor="plugin-trust-publisher">
                  <Checkbox
                    id="plugin-trust-publisher"
                    checked={trustPublisher}
                    onCheckedChange={setTrustPublisher}
                    data-testid="plugin-install-trust-publisher"
                  />
                  <span>
                    <span className="plugin-install__trust-check-name">Trust this publisher</span>{" "}
                    <span className="plugin-install__banner-desc">
                      — pin the key so future updates verify automatically
                    </span>
                  </span>
                </label>
              )}
            </div>
          </div>
        )}

        {!blocked && runsJavaScript && (
          <div
            className="plugin-install__banner plugin-install__banner--warning"
            data-testid="plugin-install-frontend-warning"
          >
            <Braces className="plugin-install__banner-icon" aria-hidden="true" />
            <div>
              <span className="plugin-install__banner-title">{FRONTEND_PLUGIN_RISK_TITLE}</span>{" "}
              <span className="plugin-install__banner-desc">
                — {FRONTEND_PLUGIN_RISK_DESCRIPTION}
              </span>
              {!isNative && gateNote && (
                <div className="plugin-install__gate-note" data-testid="plugin-install-gate-note">
                  {gateNote}
                </div>
              )}
            </div>
          </div>
        )}

        {!blocked && openSessions > 0 && (
          <div
            className="plugin-install__banner plugin-install__banner--warning"
            data-testid="plugin-install-ends-sessions"
          >
            <MEANING_ICONS.terminal className="plugin-install__banner-icon" aria-hidden="true" />
            <div>
              <span className="plugin-install__banner-title">
                {capitalize(gerund)} ends its {openSessionsText(openSessions)}
              </span>{" "}
              <span className="plugin-install__banner-desc">
                — the new version replaces the running one, so its terminals close.
              </span>
            </div>
          </div>
        )}

        {!blocked && isNative && (
          <div className="plugin-install__native" data-testid="plugin-install-native-warning">
            <Cpu className="plugin-install__native-icon" aria-hidden="true" />
            <div>
              <span className="plugin-install__native-title">Native code — runs sandboxed</span>{" "}
              <span className="plugin-install__native-desc">
                — this plugin includes a native terminal backend. It runs in a separate, sandboxed
                process that can only use its own data folder and the access listed below; termiHub
                checks every network or file request it makes. It still controls what appears in its
                terminal, so only install native plugins from sources you trust.
              </span>
              {gateNote && (
                <div className="plugin-install__gate-note" data-testid="plugin-install-gate-note">
                  {gateNote}
                </div>
              )}
            </div>
          </div>
        )}
        {!blocked && staysDisabled && (
          <div className="plugin-install__native" data-testid="plugin-install-stays-disabled">
            <PowerOff className="plugin-install__native-icon" aria-hidden="true" />
            <div>
              <span className="plugin-install__native-title">It stays disabled</span>{" "}
              <span className="plugin-install__native-desc">
                — {manifest.name} is disabled now and is not turned on by {gerund}. Enable it from
                its detail tab when you want it to run.
              </span>
            </div>
          </div>
        )}
      </div>

      {!blocked && (
        <>
          {platforms && (
            <>
              <div className="ui-section-label plugin-install__perm-title">Supported platforms</div>
              <PluginPlatformList entries={platforms} testIdBase="plugin-install" />
            </>
          )}

          <div
            className="ui-section-label plugin-install__perm-title"
            data-testid="plugin-install-perm-title"
          >
            {pluginPermissionsHeading(manifest.extensions)}
          </div>
          {manifest.permissions.length === 0 ? (
            <div className="plugin-install__perm-empty" data-testid="plugin-install-no-perms">
              {pluginNoPermissionsText(manifest.extensions)}
            </div>
          ) : (
            manifest.permissions.map((perm) => (
              <div
                className="plugin-install__perm"
                key={perm}
                data-testid={`plugin-install-perm-${perm}`}
              >
                <ShieldAlert className="plugin-install__perm-icon" aria-hidden="true" />
                <div>
                  <span className="plugin-install__perm-name">{PERMISSION_LABELS[perm]}</span>{" "}
                  <span className="plugin-install__perm-desc">
                    — {permissionDescription(perm, manifest)}
                  </span>
                  {perm === "filesystem" &&
                    (manifest.filesystemPaths?.length ?? 0) +
                      (manifest.filesystemReadPaths?.length ?? 0) >
                      0 && (
                      <PluginFilesystemPaths
                        paths={manifest.filesystemPaths ?? []}
                        readOnlyPaths={manifest.filesystemReadPaths ?? []}
                        resolved={resolvedFilesystemPaths}
                      />
                    )}
                </div>
              </div>
            ))
          )}
        </>
      )}
    </Modal>
  );
}
