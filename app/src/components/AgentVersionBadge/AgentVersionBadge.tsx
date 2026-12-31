import { CheckCircle2, Loader2 } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import type { AgentUpdateState } from "@/utils/agentVersion";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import { Badge, Tooltip, type BadgeTone } from "@/components/ui";
import "./AgentVersionBadge.css";

/** Per-state icon, short label, and accessible description (version interpolated). */
const STATE_META: Record<
  Exclude<AgentUpdateState, "unknown">,
  {
    Icon: typeof CheckCircle2;
    label: string;
    /** The shared badge tone, by meaning (#9674). */
    tone: BadgeTone;
    describe: (version: string) => string;
  }
> = {
  "up-to-date": {
    Icon: CheckCircle2,
    label: "Up to date",
    tone: "success",
    describe: (v) => `Agent up to date (v${v})`,
  },
  "update-available": {
    Icon: MEANING_ICONS.update,
    label: "Update available",
    tone: "warning",
    describe: (v) => `Update available — agent v${v}, a newer version is available`,
  },
  incompatible: {
    Icon: MEANING_ICONS.failure,
    label: "Update required",
    tone: "danger",
    describe: (v) => `Agent v${v} does not work with this termiHub — update required`,
  },
  updating: {
    Icon: Loader2,
    label: "Updating…",
    tone: "accent",
    describe: () => "Updating agent…",
  },
};

/** Props for {@link AgentVersionBadge}. */
export interface AgentVersionBadgeProps {
  /** Agent binary version string, e.g. `0.1.0`. */
  version?: string;
  /** Derived update state controlling the badge icon/colour. */
  state: AgentUpdateState;
  /** Render the state word next to the icon (used where horizontal room exists). */
  showLabel?: boolean;
  "data-testid"?: string;
}

/**
 * Compact version chip + update-state badge for a remote agent.
 *
 * Shown in the sidebar agent header, the Open Connections modal, and (in
 * summary form) the status bar. Renders nothing when the version is unknown
 * (agent disconnected / no version reported), so callers can mount it
 * unconditionally.
 */
export function AgentVersionBadge({
  version,
  state,
  showLabel = false,
  "data-testid": testId,
}: AgentVersionBadgeProps) {
  // Called before the early return so the hook order stays stable.
  const reducedMotion = usePrefersReducedMotion();
  if (state === "unknown" || !version) return null;

  const meta = STATE_META[state];
  const description = meta.describe(version);
  // The updating spinner is static under reduced motion (#4039), so the steady
  // "Updating…" word is shown beside it even where the label is normally hidden.
  const labelVisible = showLabel || (state === "updating" && reducedMotion);

  return (
    <span className="agent-version-badge" data-testid={testId}>
      {/* Each badge says what it means in the shared tooltip, never a native
          title (#9896). */}
      <Tooltip content={`Agent binary version v${version}`}>
        <Badge mono data-part="version">
          v{version}
        </Badge>
      </Tooltip>
      <Tooltip content={description}>
        <Badge
          tone={meta.tone}
          role="status"
          aria-label={description}
          data-part="state"
          data-state={state}
          icon={
            <meta.Icon
              className={
                state === "updating"
                  ? "agent-version-badge__icon motion-essential-spinner"
                  : state === "incompatible"
                    ? `agent-version-badge__icon ${MEANING_TONE_CLASS.failure}`
                    : "agent-version-badge__icon"
              }
            />
          }
        >
          {labelVisible && meta.label}
        </Badge>
      </Tooltip>
    </span>
  );
}
