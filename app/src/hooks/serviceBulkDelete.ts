import { bulkNamesList } from "@/components/Sidebar/connectionSelection";
import { tf } from "@/i18n/catalog";
import { deleteTitleMany } from "@/utils/deleteWording";
import { joinWordsCapped, quoteName } from "@/utils/joinWords";
import type { DeleteDescription } from "./useUndoableDelete";

/** One service of a bulk delete, as its confirm names it (#9698). */
export interface BulkDeletedService {
  name: string;
  /** It runs now, so deleting stops it. */
  running: boolean;
  /** What else goes with it, as one sentence about it (a chained hop). */
  note?: string | null;
}

/** `“db” is running. Deleting stops it.`, or of several, `… are running. Deleting stops them.` */
function runningSentence(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const quoted = names.map(quoteName);
  return names.length === 1
    ? tf("service.delete.many.running.one", { name: quoted[0] })
    : tf("service.delete.many.running", { names: joinWordsCapped(quoted) });
}

/**
 * The confirm of a bulk delete of tunnels or file servers (#9698), as
 * Connections' bulk delete reads (#6838): `Delete 3 tunnels?`, the names, which
 * of them run and are stopped, then what else goes with each. It always asks.
 */
export function serviceBulkDeleteDescription(
  entity: "tunnel" | "fileServer",
  services: readonly BulkDeletedService[],
  more: readonly string[] = []
): DeleteDescription {
  const notes = services.flatMap(({ name, note }) => (note ? [`${quoteName(name)}: ${note}`] : []));
  return {
    name: "",
    title: deleteTitleMany(entity, services.length),
    details: [
      `${bulkNamesList(services.map(({ name }) => name))}.`,
      runningSentence(services.filter(({ running }) => running).map(({ name }) => name)),
      ...notes,
      ...more,
    ],
    alwaysAsk: true,
  };
}
