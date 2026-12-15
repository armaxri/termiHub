import { useEffect, useState } from "react";
import {
  discoverMobaxtermConfigs,
  discoverPuttySessions,
  importSshConfigConnections,
} from "@/services/api";
import { withLoggedFallback } from "@/utils/loggedFallback";

/** What the MobaXterm search found: still looking, a configuration, or nothing. */
export type MobaxtermDiscovery =
  | { status: "checking" }
  | { status: "found"; path: string }
  | { status: "none" };

/** Import sources found on this computer (#6578, #6581). */
export interface DetectedImportSources {
  /** The MobaXterm configuration search. */
  mobaxterm: MobaxtermDiscovery;
  /** Hosts in `~/.ssh/config`; `null` while it is still being read. */
  sshHostCount: number | null;
  /** Saved PuTTY sessions (Windows only); `null` while still checking (#6583). */
  puttySessionCount: number | null;
}

/**
 * Look once for what another tool left on this computer: a MobaXterm
 * configuration, saved PuTTY sessions (#6583) and the hosts in `~/.ssh/config`.
 * Settings ▸ Import & migration puts the found sources first (#6581); the empty
 * start screen offers them as the way to bring in what the user already has (#6578).
 *
 * A failed lookup counts as "nothing found" and leaves a Log Viewer line.
 *
 * @param enabled when false, nothing is looked up and all stay unresolved
 */
export function useDetectedImportSources(enabled = true): DetectedImportSources {
  const [mobaxterm, setMobaxterm] = useState<MobaxtermDiscovery>({ status: "checking" });
  const [sshHostCount, setSshHostCount] = useState<number | null>(null);
  const [puttySessionCount, setPuttySessionCount] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void withLoggedFallback(
      discoverMobaxtermConfigs(),
      [],
      "mobaxterm_import",
      "look for a MobaXterm configuration"
    ).then((found) => {
      if (cancelled) return;
      const first = found?.[0];
      setMobaxterm(first ? { status: "found", path: first.path } : { status: "none" });
    });
    void withLoggedFallback(
      discoverPuttySessions(),
      0,
      "putty_import",
      "look for saved PuTTY sessions"
    ).then((count) => {
      if (!cancelled) setPuttySessionCount(count ?? 0);
    });
    void withLoggedFallback(
      importSshConfigConnections(),
      [],
      "import_migration",
      "count the hosts in ~/.ssh/config"
    ).then((hosts) => {
      if (!cancelled) setSshHostCount(hosts?.length ?? 0);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return { mobaxterm, sshHostCount, puttySessionCount };
}
