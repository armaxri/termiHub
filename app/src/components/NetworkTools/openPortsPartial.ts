/**
 * The words of a partial open-ports listing (#9211): the notice above the
 * table, the footer's scope note and the tooltip of a hidden owner's "—".
 *
 * A listing without root rights sees only part of what listens: `lsof`
 * (macOS) lists only the user's own sockets, `/proc` (Linux) lists every
 * socket but cannot name the process behind other users'. The copy names the
 * machine and whose rights are missing, and never advises running termiHub
 * as administrator (#8338).
 */
import type { OpenPortsPartial } from "@/types/network";
import { countOf } from "@/utils/joinWords";
import type { NetworkErrorPlace } from "./networkErrors";

/** The notice of a partial listing: what is missing, why, and the fix. */
export interface OpenPortsPartialCopy {
  heading: string;
  text: string;
}

/** The tooltip of a "—" PID/Process cell whose owner could not be read. */
export const HIDDEN_OWNER_TOOLTIP =
  "Owned by another user; the process name needs administrator rights.";

/** The user an agent listing ran as, by name when the agent named it. */
function agentUser(partial: OpenPortsPartial): string {
  return partial.user ? partial.user : "the agent's user";
}

/** The notice of a partial listing that ran on `place`. */
export function openPortsPartialCopy(
  partial: OpenPortsPartial,
  place: NetworkErrorPlace
): OpenPortsPartialCopy {
  const onAgent = place.kind === "agent";
  switch (partial.reason) {
    case "ownPortsOnly":
      return onAgent
        ? {
            heading: `Only ${agentUser(partial)}'s ports are listed`,
            text: `Ports opened by the system or by other users on ${place.name} are not shown: listing them needs administrator rights. To see them, run the agent as a user with those rights.`,
          }
        : {
            heading: "Only your user's ports are listed",
            text: "Ports opened by the system or by other users are not shown: listing them needs administrator rights. To see them, run the tool from an agent whose user has those rights.",
          };
    case "otherUsersProcessesHidden": {
      const n = partial.hiddenOwners;
      const which =
        n === 1
          ? "1 port belongs to another user; its process is hidden"
          : `${countOf(n, "port")} belong to other users; their process is hidden`;
      return onAgent
        ? {
            heading: "Some processes are hidden",
            text: `${which} from ${agentUser(partial)}, because reading it needs administrator rights. To see it, run the agent as a user with those rights.`,
          }
        : {
            heading: "Some processes are hidden",
            text: `${which} from your user, because reading it needs administrator rights. To see it, run the tool from an agent whose user has those rights.`,
          };
    }
  }
}

/**
 * The footer's note on what a partial list covers: "only yours" when other
 * users' ports are missing, "2 processes hidden" when only their process is.
 */
export function openPortsScopeNote(partial: OpenPortsPartial, place: NetworkErrorPlace): string {
  switch (partial.reason) {
    case "ownPortsOnly":
      return place.kind === "agent" ? `only ${agentUser(partial)}'s` : "only yours";
    case "otherUsersProcessesHidden":
      return `${countOf(partial.hiddenOwners, "process", "processes")} hidden`;
  }
}

/**
 * The listing's footer and run summary: "5 listening ports", with what a
 * partial list covers and the filter in brackets — "3 listening ports (only
 * yours, filtered from 9)". It never counts a partial list as complete.
 */
export function openPortsFooter(
  shown: number,
  total: number,
  filtered: boolean,
  partial: OpenPortsPartial | null | undefined,
  place: NetworkErrorPlace
): string {
  const notes = [
    partial ? openPortsScopeNote(partial, place) : null,
    filtered ? `filtered from ${total}` : null,
  ].filter((note): note is string => note != null);
  const count = countOf(shown, "listening port");
  return notes.length > 0 ? `${count} (${notes.join(", ")})` : count;
}
