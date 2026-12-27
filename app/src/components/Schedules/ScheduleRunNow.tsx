import { ConfirmDialog, toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import type { ScheduleView } from "@/types/schedule";
import { useScheduleLabels } from "./useScheduleLabels";

/** Props of {@link ScheduleRunNow}. */
export interface ScheduleRunNowProps {
  /** The schedule to run now, or `null` while nothing is asked. */
  schedule: ScheduleView | null;
  onDone: () => void;
}

/**
 * Asks before a schedule's "Run now…" (#9551): it types into remote hosts
 * unattended, so the user sees what runs where before it starts. One question
 * every time, also for a schedule never switched on: this run is confirmed
 * here, its rule still asks the first-on confirmation.
 */
export function ScheduleRunNow({ schedule, onDone }: ScheduleRunNowProps) {
  const runScheduleNow = useAppStore((s) => s.runScheduleNow);
  const labels = useScheduleLabels();
  const action = schedule ? `“${labels.actionLabel(schedule.action)}”` : "";
  const targets = schedule ? labels.targets(schedule.targets).label : "";
  return (
    <ConfirmDialog
      open={schedule !== null}
      variant="warn"
      title={tf("schedule.runNow.title", { name: schedule?.name ?? "" })}
      message={
        // The first-on confirmation's body (#9551): the same spacing and words.
        <div className="schedule-confirm">
          <p>{tf("schedule.runNow.message", { action, targets })}</p>
          <p data-testid="schedule-run-now-connects">
            {t(
              schedule?.connectIfNeeded === true
                ? "schedule.connect.confirm"
                : "schedule.runNow.skips"
            )}
          </p>
          <p>{t("schedule.runNow.recorded")}</p>
        </div>
      }
      confirmLabel={t("schedule.runNow.accept")}
      confirmVariant="primary"
      confirmOnEnter={false}
      onConfirm={async () => {
        if (schedule) {
          try {
            await runScheduleNow(schedule.id);
          } catch (err) {
            toast.failure({ title: `Couldn't run “${schedule.name}” now`, reason: err });
          }
        }
        onDone();
      }}
      onCancel={onDone}
      testIdBase="schedule-run-now-confirm"
      data-testid="schedule-run-now-confirm"
    />
  );
}
