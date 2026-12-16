import { useEffect, useState } from "react";
import { checkLocalAgentBinary } from "@/services/api";
import type { LocalAgentBinaryCheck } from "@/types/generated/LocalAgentBinaryCheck";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { clock } from "@/utils/clock";

/** Wait after the last keystroke in the path field before checking the file. */
export const LOCAL_CHECK_DELAY_MS = 300;

/**
 * The backend's verdict on a local agent file (#7776): whether a `.sig`
 * sidecar next to it verifies. `null` while no path is given, while the check
 * runs, or when it could not run — the dialog then treats the file as
 * unverified, and the setup applies the same check to the bytes it uploads.
 */
export function useLocalAgentBinaryCheck(path: string): LocalAgentBinaryCheck | null {
  const [check, setCheck] = useState<{ path: string; result: LocalAgentBinaryCheck } | null>(null);

  useEffect(() => {
    if (!path) return;
    let current = true;
    const timer = clock.setTimeout(() => {
      void runCheck(path).then((result) => {
        if (current && result) setCheck({ path, result });
      });
    }, LOCAL_CHECK_DELAY_MS);
    return () => {
      current = false;
      clock.clearTimeout(timer);
    };
  }, [path]);

  // A result for another path (the field changed since) does not count.
  return check !== null && check.path === path ? check.result : null;
}

/** Ask the backend; a failure is logged and leaves the verdict unknown. */
async function runCheck(path: string): Promise<LocalAgentBinaryCheck | null> {
  try {
    return await checkLocalAgentBinary(path);
  } catch (err) {
    frontendLog("agent_setup", `Local agent file check failed: ${errorMessage(err)}`);
    return null;
  }
}
