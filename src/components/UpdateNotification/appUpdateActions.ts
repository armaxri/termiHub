import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import { describeAppUpdateError, toAppUpdateError } from "./appUpdateError";

/**
 * Toast an in-app update failure (#6898): one plain sentence and the next step
 * for its kind, with "Retry" (calling `onRetry`) only where the kind allows it.
 */
export function reportAppUpdateFailure(
  err: unknown,
  fallback: "network" | "install",
  testIdPrefix: string,
  onRetry?: () => void
): void {
  const { kind } = toAppUpdateError(err, fallback);
  const copy = describeAppUpdateError(kind);
  toast.error(copy.title, {
    description: `${copy.summary} ${copy.nextStep}`,
    testId: `${testIdPrefix}-error-toast`,
    action:
      copy.retryable && onRetry
        ? { label: "Retry", onClick: onRetry, testId: `${testIdPrefix}-retry` }
        : undefined,
  });
}

/**
 * Install the downloaded update and restart (#5758). The one path behind every
 * "Restart to update": the popup, Settings ▸ Updates, the downloaded toast and
 * the status-bar chip (#6899). A failure toasts.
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
