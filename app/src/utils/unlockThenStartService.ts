/**
 * Unlock the credential store for a service that could not start without its
 * saved password, then start it again (#9318).
 *
 * The same pattern as a connect (#5684): ask through `requestUnlock()` with a
 * waiter naming what asked, and on `true` carry on with what was held up. The
 * service row's "Unlock" step and a background read of the service's saved
 * password both go through here, so the dialog says the same thing and the
 * start runs once however many of them waited.
 */

import { useAppStore } from "@/store/appStore";
import type { UnlockWaiter } from "@/store/slices/credentialStoreSlice";
import type { ServiceKind } from "@/utils/serviceModel";
import { frontendLog } from "@/utils/frontendLog";
import { withLoggedFallback } from "@/utils/loggedFallback";

/** The service waiting on the unlock. */
export interface UnlockingService {
  kind: ServiceKind;
  id: string;
  name: string;
  /** The saved secret its start reads; a password unless a tunnel's key. */
  secret?: UnlockWaiter["secret"];
}

/** Services whose unlock-then-start is under way, keyed `kind:id`. */
const inFlight = new Set<string>();

/** The dialog's waiter for `service`. */
export function serviceUnlockWaiter(service: UnlockingService): UnlockWaiter {
  return { name: service.name, secret: service.secret ?? "password", service: service.kind };
}

/**
 * Run `gate` for `service` (what it waited for: an unlock, its agent's connect)
 * and run `start` once it says `true` (#9318, #9819). Resolves `true` when the
 * gate passed (the start's own failure shows on its row and toast), `false`
 * when it did not or this service already waits. The one path behind every
 * step that does what the service waited for and then starts it.
 */
export async function thenStartService(
  service: Pick<UnlockingService, "kind" | "id">,
  what: string,
  gate: () => Promise<boolean>,
  start: () => Promise<void>
): Promise<boolean> {
  const key = `${service.kind}:${service.id}`;
  if (inFlight.has(key)) return false;
  inFlight.add(key);
  try {
    if (!(await gate())) return false;
    frontendLog("service", `${what} for ${key}: starting it again`);
    // The start tells its own failure on the row and in a toast.
    await withLoggedFallback(start(), undefined, "service", `start ${key} after ${what}`, "debug");
    return true;
  } finally {
    inFlight.delete(key);
  }
}

/**
 * Open the unlock dialog naming `service`, and run `start` once unlocked.
 * Resolves `true` when it was unlocked (the start's own failure shows on its
 * row and toast), `false` when the dialog was dismissed or this service
 * already waits.
 */
export function unlockThenStartService(
  service: UnlockingService,
  start: () => Promise<void>
): Promise<boolean> {
  return thenStartService(
    service,
    "unlocked",
    () => useAppStore.getState().requestUnlock({ waiter: serviceUnlockWaiter(service) }),
    start
  );
}
