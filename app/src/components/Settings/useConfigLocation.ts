import { useEffect, useState } from "react";
import { getConfigDir, listConfigFiles } from "@/services/api";
import type { ConfigFileStatus } from "@/types/connection";
import { errorMessage } from "@/utils/errorMessage";
import { frontendWarn } from "@/utils/frontendLog";

/** What {@link useConfigLocation} reports. */
export interface ConfigLocation {
  /** The folder termiHub keeps its settings and connections in, once known. */
  dir: string | null;
  /** Each known config file and whether it exists there yet. */
  files: ConfigFileStatus[];
  /** Why the folder could not be found, or `null`. */
  error: string | null;
}

/**
 * The folder this running app keeps its settings and connections in, and which
 * of its config files exist there (#7140). Installed and portable mode alike:
 * the backend reports the directory the app actually uses. With
 * `listFiles: false` only the folder is looked up.
 */
export function useConfigLocation({
  listFiles = true,
}: { listFiles?: boolean } = {}): ConfigLocation {
  const [location, setLocation] = useState<ConfigLocation>({
    dir: null,
    files: [],
    error: null,
  });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let dir: string;
      try {
        dir = await getConfigDir();
      } catch (err) {
        frontendWarn("settings", `resolving the config directory failed: ${errorMessage(err)}`);
        if (!cancelled) setLocation({ dir: null, files: [], error: errorMessage(err) });
        return;
      }
      if (cancelled) return;
      setLocation({ dir, files: [], error: null });
      if (!listFiles) return;
      try {
        const files = await listConfigFiles(dir);
        if (!cancelled) setLocation({ dir, files, error: null });
      } catch (err) {
        // The path is still worth showing; only the file list is missing.
        frontendWarn("settings", `listing config files failed: ${errorMessage(err)}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [listFiles]);

  return location;
}
