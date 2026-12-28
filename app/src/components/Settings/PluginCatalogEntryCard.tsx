import { CircleCheck, Cpu, Download } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { BLOCKED_GLYPH } from "@/components/Sidebar/wordMark";
import type { PluginIndexEntryView } from "@/types/plugin";
import { Badge, Button, type BadgeTone } from "@/components/ui";

import { ICON_SIZE } from "@/components/ui/iconSize";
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
 * A badge's tone: `ok` fits this computer, `warn` wants a look, `blocked`
 * holds the install back (wrong ABI, platform or toolchain).
 */
type CompatTone = "ok" | "warn" | "blocked";

interface CompatibilityBadge {
  key: string;
  tone: CompatTone;
  label: string;
  title: string;
}

/** The compatibility badges for one entry: ABI, platform, toolchain, native. */
function compatibilityBadges(view: PluginIndexEntryView): CompatibilityBadge[] {
  const { entry } = view;
  const badges: CompatibilityBadge[] = [
    {
      key: "abi",
      tone: view.abiCompatible ? "ok" : "blocked",
      label: `ABI ${entry.minHostAbi}`,
      title: view.abiCompatible
        ? `Needs plugin ABI ${entry.minHostAbi}; this termiHub provides ${view.hostAbi}.`
        : `Needs plugin ABI ${entry.minHostAbi}; this termiHub only provides ${view.hostAbi}.`,
    },
    {
      key: "platform",
      tone: view.platformSupported ? "ok" : "blocked",
      label: view.platformSupported ? "This computer" : "Not for this computer",
      title: `Packages: ${entry.packages.flatMap((p) => p.platforms).join(", ")}. This computer: ${view.hostPlatform}.`,
    },
  ];
  if (entry.native) {
    const toolchain: Record<string, Omit<CompatibilityBadge, "key">> = {
      match: {
        tone: "ok",
        label: "Toolchain match",
        title: `Built with ${entry.toolchain?.rustc ?? ""}, the same Rust toolchain as this termiHub.`,
      },
      mismatch: {
        tone: "blocked",
        label: "Toolchain mismatch",
        title: `Built with ${entry.toolchain?.rustc ?? ""} (panic=${entry.toolchain?.panicStrategy ?? ""}); this termiHub would refuse to load it.`,
      },
      undeclared: {
        tone: "warn",
        label: "Toolchain unknown",
        title: "The index lists no build toolchain; termiHub checks it when the plugin loads.",
      },
    };
    const t = toolchain[view.toolchain];
    if (t) badges.push({ key: "toolchain", ...t });
  }
  return badges;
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
  ok: CircleCheck,
  warn: MEANING_ICONS.warning,
  blocked: BLOCKED_GLYPH,
} as const satisfies Record<CompatTone, unknown>;

/**
 * A compatibility badge's shared badge tone (#9674): a fit passed, a look is
 * wanted, or the install is held back. Held back is amber like the sidebar's
 * Blocked mark (#8239), never the failure red.
 */
const COMPAT_BADGE_TONE = {
  ok: "success",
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
  const current = liveInstalledVersion === entry.version;
  const installable = view.installable && !current;
  // Already-installed states speak for themselves in the status line; only a
  // real blocker (ABI, platform, toolchain) needs its reason spelled out.
  const alreadyInstalled =
    current || view.installStatus === "installed" || view.installStatus === "installedNewer";
  const showReason = !installable && !alreadyInstalled && Boolean(view.blockedReason);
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
          <Badge
            tone="warning"
            icon={<Cpu size={ICON_SIZE.xs} />}
            title="Runs native code in a sandboxed plugin process. Needs “Enable native plugins” turned on in “Settings ▸ Plugins” and a per-plugin trust acknowledgement."
            data-testid={`plugin-catalog-native-${entry.id}`}
          >
            Native
          </Badge>
        )}
        <span className="plugin-catalog__entry-author">by {entry.author}</span>
      </div>
      <p className="plugin-catalog__entry-desc">{entry.description}</p>
      <div className="plugin-catalog__badges">
        {compatibilityBadges(view).map((b) => {
          const Icon = TONE_ICON[b.tone];
          return (
            <Badge
              key={b.key}
              tone={COMPAT_BADGE_TONE[b.tone]}
              icon={<Icon size={ICON_SIZE.xs} />}
              title={b.title}
              data-testid={`plugin-catalog-${b.key}-${entry.id}`}
              data-tone={b.tone}
            >
              {b.label}
            </Badge>
          );
        })}
      </div>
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
            id={blockedId}
            className="plugin-catalog__entry-blocked"
            data-testid={`plugin-catalog-blocked-${entry.id}`}
          >
            {view.blockedReason}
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
