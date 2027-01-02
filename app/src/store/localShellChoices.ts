/**
 * The detected shells and WSL distributions behind the local shell choices
 * (#8845), read from the backend once and again whenever a picker opens.
 *
 * Session-only: nothing is persisted.
 */

import { create } from "zustand";
import { useEffect } from "react";
import type { WslDistributionListing } from "@/types/generated/WslDistributionListing";
import { listWslDistributions } from "@/services/api";
import { detectAvailableShells } from "@/utils/shell-detection";
import { currentSettingsView } from "@/store/settingsBridge";
import { useAppStore } from "@/store/appStore";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import {
  buildLocalShellChoices,
  type LocalShellChoices,
  type ShellDetection,
} from "@/utils/localShellChoices";

interface LocalShellSourcesState {
  /** The detected shells, or `null` before the first read. */
  shells: string[] | null;
  /** The WSL listing, or `null` before the first read. */
  wsl: WslDistributionListing | null;
  /** Whether the last read failed (#8979); a new read clears it. */
  failed: boolean;
  /** What went wrong when the last read failed (#10269), else `null`. */
  error: string | null;
  /** Read both again; concurrent calls share one read. */
  refresh: () => Promise<void>;
}

let inFlight: Promise<void> | null = null;

/** The WSL listing, or "none installed" when the backend cannot be asked. */
async function readWsl(): Promise<WslDistributionListing> {
  try {
    return await listWslDistributions();
  } catch (err) {
    frontendLog("shell_choices", `WSL distributions unavailable: ${errorMessage(err)}`);
    return { state: "noneInstalled" };
  }
}

export const useLocalShellSources = create<LocalShellSourcesState>((set) => ({
  shells: null,
  wsl: null,
  failed: false,
  error: null,
  refresh: () => {
    if (inFlight) return inFlight;
    set({ failed: false, error: null });
    inFlight = Promise.all([detectAvailableShells(), readWsl()])
      .then(([shells, wsl]) => set({ shells, wsl }))
      .catch((err: unknown) => {
        set({ failed: true, error: errorMessage(err) });
        throw err;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  },
}));

/** Read the shells again, logging instead of failing. */
export function refreshLocalShellSources(): void {
  useLocalShellSources
    .getState()
    .refresh()
    .catch((err: unknown) =>
      frontendLog("shell_choices", `shell detection failed: ${errorMessage(err)}`)
    );
}

/**
 * The local shell choices for a picker, the default marked. The shells are
 * read when the first picker mounts; call {@link refreshLocalShellSources}
 * when a picker opens to pick up a newly installed shell.
 */
export function useLocalShellChoices(): LocalShellChoices {
  const shells = useLocalShellSources((s) => s.shells);
  const wsl = useLocalShellSources((s) => s.wsl);
  const failed = useLocalShellSources((s) => s.failed);
  const error = useLocalShellSources((s) => s.error);
  const platformDefault = useAppStore((s) => s.defaultShell);
  useEffect(() => {
    if (useLocalShellSources.getState().shells === null) refreshLocalShellSources();
  }, []);
  // Read on each render: a picker re-renders as it opens, so the default
  // marker follows Settings ▸ Default shell.
  return buildLocalShellChoices({
    shells: shells ?? [],
    wsl,
    settings: currentSettingsView(),
    platformDefault,
    detection: shellDetection(shells, failed),
    detectionError: error,
  });
}

/** Where the detection stands: a read landed, failed, or is still awaited. */
export function shellDetection(shells: string[] | null, failed: boolean): ShellDetection {
  if (shells !== null) return "done";
  return failed ? "failed" : "pending";
}
