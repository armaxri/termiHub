import { CircleCheck, CircleMinus, ShieldAlert } from "lucide-react";
import { Tooltip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";

/** What "filtered" means, on its tooltip and in the note above the results. */
const FILTERED_HELP = "No answer: a firewall probably drops it";

/** A result state's tone and icon. */
interface StateLook {
  tone: "success" | "neutral" | "warning" | "error";
  Icon: typeof CircleCheck;
  /** A class that gives the icon its meaning's tone (the failure octagon). */
  iconClass?: string;
}

const ANSWERED: StateLook = { tone: "success", Icon: CircleCheck };
const SILENT: StateLook = { tone: "neutral", Icon: CircleMinus };

/**
 * Each result state's tone and icon, for every network tool's results table
 * (#6834, #8339). The icon shapes differ, and the state word stays, so the
 * states read apart without colour. A port that is open and a host that is up
 * both answered, so they look the same; closed and down look the same too.
 * An HTTP check that got its expected answer (`ok`) answered as well; one that
 * did not (`failed`) draws the app's failure octagon (#8437).
 */
const STATE_LOOK: Record<string, StateLook> = {
  open: ANSWERED,
  up: ANSWERED,
  closed: SILENT,
  down: SILENT,
  filtered: { tone: "warning", Icon: ShieldAlert },
  ok: ANSWERED,
  failed: {
    tone: "error",
    Icon: MEANING_ICONS.failure,
    iconClass: MEANING_TONE_CLASS.failure,
  },
};

interface ResultStateBadgeProps {
  /** The state: `open`, `closed`, `filtered`, `up`, `down`, `ok` or `failed`. */
  state: string;
  /** The words shown, when they say more than the state (`Failed: 503`). */
  label?: string;
}

/**
 * A result's state with its tone and icon, in a network tool's results table
 * (Port check's State, Ping sweep's Status, the HTTP monitor's Result).
 * "filtered" explains itself on hover.
 */
export function ResultStateBadge({ state, label }: ResultStateBadgeProps) {
  const look = STATE_LOOK[state] ?? SILENT;
  const badge = (
    <span className={`network-result-state network-result-state--${look.tone}`} data-state={state}>
      <look.Icon
        size={ICON_SIZE.sm}
        aria-hidden="true"
        className={`network-result-state__icon${look.iconClass ? ` ${look.iconClass}` : ""}`}
      />
      {label ?? state}
    </span>
  );
  return state === "filtered" ? (
    <Tooltip content={FILTERED_HELP} side="top">
      {badge}
    </Tooltip>
  ) : (
    badge
  );
}
