import { CircleCheck, CircleMinus, ShieldAlert } from "lucide-react";
import { Tooltip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

/** What "filtered" means, on its tooltip and in the note above the results. */
const FILTERED_HELP = "No answer: a firewall probably drops it";

/** A result state's tone and icon. */
interface StateLook {
  tone: "success" | "neutral" | "warning";
  Icon: typeof CircleCheck;
}

const ANSWERED: StateLook = { tone: "success", Icon: CircleCheck };
const SILENT: StateLook = { tone: "neutral", Icon: CircleMinus };

/**
 * Each result state's tone and icon, for every network tool's results table
 * (#6834, #8339). The icon shapes differ, and the state word stays, so the
 * states read apart without colour. A port that is open and a host that is up
 * both answered, so they look the same; closed and down look the same too.
 */
const STATE_LOOK: Record<string, StateLook> = {
  open: ANSWERED,
  up: ANSWERED,
  closed: SILENT,
  down: SILENT,
  filtered: { tone: "warning", Icon: ShieldAlert },
};

interface ResultStateBadgeProps {
  /** The state word: `open`, `closed`, `filtered`, `up` or `down`. */
  state: string;
}

/**
 * A result's state with its tone and icon, in a network tool's results table
 * (Port check's State, Ping sweep's Status). "filtered" explains itself on hover.
 */
export function ResultStateBadge({ state }: ResultStateBadgeProps) {
  const look = STATE_LOOK[state] ?? SILENT;
  const badge = (
    <span className={`network-result-state network-result-state--${look.tone}`} data-state={state}>
      <look.Icon size={ICON_SIZE.sm} aria-hidden="true" className="network-result-state__icon" />
      {state}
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
