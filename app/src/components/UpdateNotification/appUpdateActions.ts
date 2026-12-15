import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import { describeAppUpdateError, toAppUpdateError } from "./appUpdateError";

/**
 * Toast an in-app update failure (#6898): one plain sentence and the next step
 * for its kind, with "Retry" (calling `onRetry`) only where the kind allows it.
 * It is a {@link toast.failure} (#6972): the title is the "Couldn't …" line
 * from {@link describeAppUpdateError}, the description says why and what next.
 */
export function reportAppUpdateFailure(
  err: unknown,
  fallback: "network" | "install",
  testIdPrefix: string,
  onRetry?: () => void
): void {
  const { kind } = toAppUpdateError(err, fallback);
  const copy = describeAppUpdateError(kind);
  toast.failure({
    title: copy.title,
    reason: `${copy.summary} ${copy.nextStep}`,
    testId: `${testIdPrefix}-error-toast`,
    retry: copy.retryable ? onRetry : undefined,
    retryTestId: `${testIdPrefix}-retry`,
  });
}

/**
 * Install the downloaded update and restart (#5758). The one path behind every
 * "Restart to update": the popup, Settings ▸ Updates and the downloaded toast
 * (#6899). A failure toasts.
 */
export async function restartToUpdate(testIdPrefix: string): Promise<void> {
  try {
    await useAppStore.getState().restartToInstallUpdate();
  } catch (err) {
    reportAppUpdateFailure(err, "install", testIdPrefix);
  }
}

/**
 * Download and verify the update (#5758). Success toasts with a "Restart to
 * update" action (#6899); a failure toasts with "Retry" where it applies.
 */
export async function downloadUpdate(testIdPrefix: string): Promise<void> {
  try {
    await useAppStore.getState().downloadAppUpdate();
    // toast-policy: background — the download finished in the background
    toast.success("Update downloaded and verified. Restart to finish.", {
      testId: `${testIdPrefix}-ready-toast`,
      action: {
        label: "Restart to update",
        onClick: () => void restartToUpdate(testIdPrefix),
        testId: `${testIdPrefix}-ready-restart`,
      },
    });
  } catch (err) {
    reportAppUpdateFailure(err, "network", testIdPrefix, () => void downloadUpdate(testIdPrefix));
  }
}
