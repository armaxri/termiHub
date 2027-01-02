import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";

/**
 * The words of the global pause (#10266): a verb, not a switch, so an "off"
 * switch beside "Schedules" never reads as if the schedules were off. The
 * Schedules header and the status-bar chip's menu say the same.
 */
export function pauseAllLabel(paused: boolean): string {
  return paused ? "Resume all schedules" : "Pause all schedules";
}

/**
 * Pause (`true`) or resume (`false`) every schedule, the one action of the
 * Schedules header and the status-bar chip (#10266). A refusal says so in a
 * failure toast that offers to try again.
 */
export async function pauseSchedules(next: boolean): Promise<void> {
  try {
    await useAppStore.getState().setSchedulesPaused(next);
  } catch (err) {
    toast.failure({
      title: `Couldn't ${next ? "pause" : "resume"} schedules`,
      reason: err,
      retry: () => void pauseSchedules(next),
    });
  }
}
