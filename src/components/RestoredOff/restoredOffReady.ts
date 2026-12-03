import type { AppState } from "@/store/appStore";
import type { RestoredStart } from "@/types/backup";

/** The store flag that says a section's list has finished its first load. */
type LoadedFlag =
  | "automationsLoaded"
  | "schedulesLoaded"
  | "tunnelsLoaded"
  | "embeddedServersLoaded";

/**
 * The lists an entry is shown from and turned on with (#6350): a schedule names its
 * automation's steps, an automation its own; a tunnel and a file server are turned on
 * from their stored config.
 */
function flagsFor(section: string): LoadedFlag[] {
  switch (section) {
    case "schedules":
      return ["schedulesLoaded", "automationsLoaded"];
    case "automations":
      return ["automationsLoaded"];
    case "tunnels":
      return ["tunnelsLoaded"];
    case "embeddedServers":
      return ["embeddedServersLoaded"];
    default:
      return [];
  }
}

/**
 * Whether every list the entries need has loaded, so the question can name what each
 * does and turn it on, instead of showing blanks or saying it is not found (#6350).
 */
export function restoredOffReady(state: AppState, entries: readonly RestoredStart[]): boolean {
  return entries.every((entry) => flagsFor(entry.section).every((flag) => state[flag]));
}
