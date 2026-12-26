import { tf, t } from "@/i18n/catalog";
import type { UnlockWaiter } from "@/store/slices/credentialStoreSlice";
import { quoteName } from "@/utils/joinWords";

/** "prod-db (SSH)", or just "prod-db" when the connection type is unknown. */
function waiterTarget(waiter: UnlockWaiter): string {
  return waiter.transport
    ? tf("unlockDialog.waiting.target", { name: waiter.name, transport: waiter.transport })
    : waiter.name;
}

/** One waiter on its own: what it is and the secret it reads. */
function singleText(waiter: UnlockWaiter): string {
  // A background read whose owner has no name (#9318).
  if (!waiter.name) {
    return waiter.secret === "passphrase"
      ? t("unlockDialog.waiting.background.passphrase")
      : t("unlockDialog.waiting.background");
  }
  const name = quoteName(waiter.name);
  if (waiter.service === "fileServer")
    return tf("unlockDialog.waiting.fileServer.password", { name });
  if (waiter.service === "tunnel") {
    return waiter.secret === "passphrase"
      ? tf("unlockDialog.waiting.tunnel.passphrase", { name })
      : tf("unlockDialog.waiting.tunnel.password", { name });
  }
  const target = waiterTarget(waiter);
  return waiter.secret === "passphrase"
    ? tf("unlockDialog.waiting.passphrase", { target })
    : tf("unlockDialog.waiting.password", { target });
}

/** The first of several waiters, as the "… and N more" line names it. */
function mixedTarget(waiter: UnlockWaiter): string {
  if (!waiter.name) return t("unlockDialog.waiting.background.short");
  const name = quoteName(waiter.name);
  if (waiter.service === "fileServer")
    return tf("unlockDialog.waiting.mixedTarget.fileServer", { name });
  if (waiter.service === "tunnel") return tf("unlockDialog.waiting.mixedTarget.tunnel", { name });
  return waiterTarget(waiter);
}

/**
 * The unlock dialog's line naming what waits on it (#5684), or `null` for a
 * plain unlock with nothing waiting (the status-bar lock).
 *
 * One waiting connect is named with the secret it reads: "Unlock to connect
 * to prod-db (SSH) with its saved password." A waiting service start names the
 * service (#9318): "Unlock to start the file server “share” with its saved
 * password." Several connects name the first and count the rest: "… to prod-db
 * (SSH) and 2 more connections with their saved credentials."; a mix with a
 * service or a background read reads "Unlock for the file server “share” and
 * 1 more waiting on saved credentials."
 */
export function unlockWaitingText(waiters: readonly UnlockWaiter[]): string | null {
  const [first, ...rest] = waiters;
  if (!first) return null;
  if (rest.length === 0) return singleText(first);
  const connectsOnly = waiters.every((w) => w.name && !w.service);
  if (!connectsOnly) {
    return tf("unlockDialog.waiting.mixed", { first: mixedTarget(first), count: rest.length });
  }
  return tf(
    rest.length === 1 ? "unlockDialog.waiting.many.one" : "unlockDialog.waiting.many.other",
    {
      target: waiterTarget(first),
      count: rest.length,
    }
  );
}
