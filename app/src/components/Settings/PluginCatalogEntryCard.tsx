import { Cpu, Download } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { BLOCKED_GLYPH } from "@/components/Sidebar/wordMark";
import type { PluginIndexEntryView } from "@/types/plugin";
import { Badge, Button, Tooltip, type BadgeProps, type BadgeTone } from "@/components/ui";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { FieldLink } from "@/components/ui/FieldLink";
import { checkForUpdatesAndOpen } from "@/components/UpdateNotification/openUpdatesPage";
/** Props for {@link PluginCatalogEntryCard}. */
export interface PluginCatalogEntryCardProps {
  view: PluginIndexEntryView;
  /**
   * The version of this plugin currently installed, from the live plugin list
   * (fresher than the index fetch, so a just-finished install shows at once).
   */
  liveInstalledVersion: string | null;
  /** Start the verified download → install dialog flow. */
  onInstall: (view: PluginIndexEntryView) => Promise<void>;
}

/**
 * A badge's tone: `warn` wants a look, `blocked` holds the install back (not
 * for this computer, needs a newer termiHub, built for another termiHub). A
 * fit that passed draws no badge at all (#9849).
 */
type CompatTone = "warn" | "blocked";

interface CompatibilityBadge {
  key: string;
  tone: CompatTone;
  label: string;
  /** The plain-words explanation, shown in the shared Tooltip. */
  detail: string;
}

/** The ABI badge's explanation; its next step is the blocked line (#9949). */
const ABI_NEXT_STEP_DETAIL =
  "This plugin needs a newer version of termiHub. Update termiHub to install it.";

/** The one next step beside the button when the plugin needs a newer termiHub. */
const ABI_NEXT_STEP = "Update termiHub to install it.";

/** The link after the ABI next step: the one manual update check (#9975). */
const CHECK_FOR_UPDATES_LABEL = "Check for updates";

/**
 * The line beside the disabled button. The "Needs a newer termiHub" badge
 * already names the cause, so the line gives only the next step rather than
 * the backend's sentence a second time (#9949); other causes keep the
 * backend's plain reason.
 */
function blockedLine(view: PluginIndexEntryView): string | undefined {
  return view.abiCompatible ? view.blockedReason : ABI_NEXT_STEP;
}

/**
 * The compatibility badges for one entry, only for what the user needs to
 * know: a blocker or a warning, in plain words. An entry that fits this
 * computer shows none, so a real blocker is not lost among build jargon (#9849).
 */
function compatibilityBadges(view: PluginIndexEntryView): CompatibilityBadge[] {
  const { entry } = view;
  const badges: CompatibilityBadge[] = [];
  if (!view.abiCompatible) {
    badges.push({
      key: "abi",
      tone: "blocked",
      label: "Needs a newer termiHub",
      detail:
        `${ABI_NEXT_STEP_DETAIL} ` +
        `It needs plugin interface ${entry.minHostAbi}; this termiHub has ${view.hostAbi}.`,
    });
  }
  if (!view.platformSupported) {
    const platforms = [...new Set(entry.packages.flatMap((p) => p.platforms))].join(", ");
    badges.push({
      key: "platform",
      tone: "blocked",
      label: "Not for this computer",
      detail: `There is no package for this computer. It is offered for: ${platforms}.`,
    });
  }
  // A plugin that needs a newer termiHub cannot have its build checked against
  // this one, and the fix is the same (update termiHub): one cause, one badge (#9949).
  if (entry.native && view.toolchain === "mismatch" && view.abiCompatible) {
    badges.push({
      key: "toolchain",
      tone: "blocked",
      label: "Built for another termiHub",
      detail:
        "It was built for a different termiHub build, so this termiHub would refuse to load it.",
    });
  }
  if (entry.native && view.toolchain === "undeclared") {
    badges.push({
      key: "toolchain",
      tone: "warn",
      label: "Build not checked yet",
      detail:
        "The plugin index does not say how this plugin was built. termiHub checks it when the plugin loads.",
    });
  }
  return badges;
}

/** What the Native badge explains in its tooltip. */
const NATIVE_DETAIL =
  "Runs native code in a sandboxed plugin process. Needs “Enable native plugins” turned on in “Settings ▸ Plugins” and a per-plugin trust acknowledgement.";

/**
 * A badge with its explanation in the shared {@link Tooltip}, focusable so a
 * keyboard user can open it (the Badge doc allows `tabIndex={0}` for this).
 */
function ExplainedBadge({ detail, ...props }: BadgeProps & { detail: string }) {
  return (
    <Tooltip content={detail}>
      <Badge tabIndex={0} {...props} />
    </Tooltip>
  );
}

/** The status line + action label for the entry's install state. */
function installState(
  view: PluginIndexEntryView,
  liveInstalledVersion: string | null
): { status: string | null; action: string } {
  const listed = view.entry.version;
  if (liveInstalledVersion === listed) {
    return { status: "Installed", action: "Install" };
  }
  if (view.installStatus === "updateAvailable") {
    return {
      status: `Update available: v${view.installedVersion ?? "?"} → v${listed}`,
      action: "Update…",
    };
  }
  if (view.installStatus === "installedNewer") {
    return { status: `Installed v${view.installedVersion ?? "?"} (newer)`, action: "Install" };
  }
  if (view.installStatus === "installed") return { status: "Installed", action: "Install" };
  return { status: null, action: "Install…" };
}

/**
 * A badge's glyph by tone. A "blocked" badge says this computer cannot install
 * the listed version (wrong ABI, platform or toolchain): nothing failed, the
 * install is held back, so it draws the sidebar's held-back mark, the amber
 * "no" sign (`BLOCKED_GLYPH` in `BLOCKED_TONE`), not the failure octagon or
 * the circle-! (#8235, #8239). Red stays for a failure.
 */
const TONE_ICON = {
  warn: MEANING_ICONS.warning,
  blocked: BLOCKED_GLYPH,
} as const satisfies Record<CompatTone, unknown>;

/**
 * A compatibility badge's shared badge tone (#9674): a look is wanted, or the
 * install is held back. Held back is amber like the sidebar's
 * Blocked mark (#8239), never the failure red.
 */
const COMPAT_BADGE_TONE = {
  warn: "warning",
  blocked: "warning",
} as const satisfies Record<CompatTone, BadgeTone>;

/**
 * One plugin listed in the curated plugin index: name, version,
 * author, description, compatibility badges and the Install / Update action.
 * The action is disabled — with the reason shown — whenever this computer
 * cannot install the listed version.
 */
export function PluginCatalogEntryCard({
  view,
  liveInstalledVersion,
  onInstall,
}: PluginCatalogEntryCardProps) {
  const { entry } = view;
  const { status, action } = installState(view, liveInstalledVersion);
  const badges = compatibilityBadges(view);
  const current = liveInstalledVersion === entry.version;
  const installable = view.installable && !current;
  // Already-installed states speak for themselves in the status line; only a
  // real blocker (ABI, platform, toolchain) needs its reason spelled out.
  const alreadyInstalled =
    current || view.installStatus === "installed" || view.installStatus === "installedNewer";
  const reason = blockedLine(view);
  const showReason = !installable && !alreadyInstalled && Boolean(reason);
  // The reason sits on screen beside the button, so the button points at it
  // rather than repeating it in a tooltip; an installed version's status line
  // already says why it is off (#9786).
  const blockedId = `plugin-catalog-blocked-${entry.id}-reason`;

  return (
    <li className="plugin-catalog__entry" data-testid={`plugin-catalog-entry-${entry.id}`}>
      <div className="plugin-catalog__entry-head">
        <span className="plugin-catalog__entry-name">{entry.name}</span>
        <span className="plugin-catalog__entry-version">v{entry.version}</span>
        {entry.native && (
          <ExplainedBadge
            tone="warning"
            icon={<Cpu size={ICON_SIZE.xs} />}
            detail={NATIVE_DETAIL}
            data-testid={`plugin-catalog-native-${entry.id}`}
          >
            Native
          </ExplainedBadge>
        )}
        <span className="plugin-catalog__entry-author">by {entry.author}</span>
      </div>
      <p className="plugin-catalog__entry-desc">{entry.description}</p>
      {badges.length > 0 && (
        <div className="plugin-catalog__badges">
          {badges.map((b) => {
            const Icon = TONE_ICON[b.tone];
            return (
              <ExplainedBadge
                key={b.key}
                tone={COMPAT_BADGE_TONE[b.tone]}
                icon={<Icon size={ICON_SIZE.xs} />}
                detail={b.detail}
                data-testid={`plugin-catalog-${b.key}-${entry.id}`}
                data-tone={b.tone}
              >
                {b.label}
              </ExplainedBadge>
            );
          })}
        </div>
      )}
      <div className="plugin-catalog__entry-foot">
        {status && (
          <span
            className="plugin-catalog__entry-status"
            data-testid={`plugin-catalog-status-${entry.id}`}
          >
            {view.installStatus === "updateAvailable" && !current && (
              <MEANING_ICONS.update size={ICON_SIZE.xs} aria-hidden="true" />
            )}
            {status}
          </span>
        )}
        {showReason && (
          <span
            className="plugin-catalog__entry-blocked"
            data-testid={`plugin-catalog-blocked-${entry.id}`}
          >
            <span id={blockedId}>{reason}</span>
            {/* Needs a newer termiHub: one click to the update check, in the
                shared inline link of every next-step line (#9975). */}
            {!view.abiCompatible && (
              <>
                {" "}
                <FieldLink
                  onGoToField={checkForUpdatesAndOpen}
                  testId={`plugin-catalog-check-updates-${entry.id}`}
                >
                  {CHECK_FOR_UPDATES_LABEL}
                </FieldLink>
              </>
            )}
          </span>
        )}
        <Button
          variant={installable ? "primary" : "secondary"}
          size="sm"
          icon={<Download size={ICON_SIZE.sm} />}
          disabled={!installable}
          aria-describedby={showReason ? blockedId : undefined}
          onClick={() => onInstall(view)}
          errorToast={false}
          data-testid={`plugin-catalog-install-${entry.id}`}
        >
          {action}
        </Button>
      </div>
    </li>
  );
}
