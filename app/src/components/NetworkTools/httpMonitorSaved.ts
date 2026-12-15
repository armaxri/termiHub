import type { HttpMonitorState } from "@/types/network";
import { tf } from "@/i18n/catalog";
import type { SavedStatus } from "./HttpMonitorEditor";

/**
 * The save line as it is true now (#6696). "Saved and started" is written when
 * the save runs, but the monitor can stop afterwards (Stop on its entry, the
 * sidebar, or the backend ending it). The monitor list from the backend is the
 * source of truth for whether it runs, so a save that started or restarted a
 * monitor which is no longer running says it has stopped since instead.
 */
export function savedStatusNow(
  saved: SavedStatus | null,
  monitors: readonly HttpMonitorState[]
): SavedStatus | null {
  if (!saved?.ran) return saved;
  const monitor = monitors.find((m) => m.config.id === saved.monitorId);
  // Not listed yet: the list refresh after the save is still in flight.
  if (!monitor || monitor.running) return saved;
  return { ...saved, message: tf("monitor.form.savedNowStopped", { name: saved.name }) };
}
