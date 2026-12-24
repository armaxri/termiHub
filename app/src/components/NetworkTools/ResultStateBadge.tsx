import type { ReactNode } from "react";
import { CircleCheck, CircleMinus, ShieldAlert } from "lucide-react";
import { Tooltip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { NetworkRunStatus } from "@/types/network";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { RUN_STATUS_LABEL } from "./runHistoryFormat";

/** What "filtered" means, on its tooltip and in the note above the results. */
const FILTERED_HELP = "No answer: a firewall probably drops it";

/** A result state's tone and icon. */
interface StateLook {
  tone: "success" | "neutral" | "warning" | "failure";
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

/**
 * A recorded run's status (#8435), in the same cell: a finished run the
 * check the tab strip draws for a finished run, a failed one the failure
 * octagon and a canceled one the stop square (`MEANING_ICONS`).
 */
const RUN_STATUS_LOOK: Record<NetworkRunStatus, StateLook> = {
  completed: ANSWERED,
  error: { tone: "failure", Icon: MEANING_ICONS.failure },
  canceled: { tone: "neutral", Icon: MEANING_ICONS.stop },
};

/** The one state cell: the toned icon, then the word. */
function StateCell({
  look,
  state,
  children,
}: {
  look: StateLook;
  state: string;
  children: ReactNode;
}) {
  return (
    <span className={`network-result-state network-result-state--${look.tone}`} data-state={state}>
      <look.Icon
        size={ICON_SIZE.sm}
        aria-hidden="true"
        className={
          look.tone === "failure"
            ? `network-result-state__icon ${MEANING_TONE_CLASS.failure}`
            : "network-result-state__icon"
        }
      />
      {children}
    </span>
  );
}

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
    <StateCell look={look} state={state}>
      {state}
    </StateCell>
  );
  return state === "filtered" ? (
    <Tooltip content={FILTERED_HELP} side="top">
      {badge}
    </Tooltip>
  ) : (
    badge
  );
}

/**
 * A recorded run's status with its glyph and word (#8435): the run history's
 * rows and the run detail dialog draw it with the results tables' state cell.
 */
export function RunStatusBadge({ status }: { status: NetworkRunStatus }) {
  return (
    <StateCell look={RUN_STATUS_LOOK[status]} state={status}>
      {RUN_STATUS_LABEL[status]}
    </StateCell>
  );
}
