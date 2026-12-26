import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";
import { safeOpenExternal } from "@/utils/safeOpenExternal";
import { errorMessage } from "@/utils/errorMessage";
import { describeAppUpdateError, toAppUpdateError } from "./appUpdateError";

/** The label of every button that opens the update's downloads page (#9111). */
export const OPEN_DOWNLOADS_LABEL = "Open downloads page";

/**
 * The label of every button that downloads the update again after a dropped
 * download (#9111): the popup, Settings ▸ Updates and the failure toast.
 */
export const RETRY_DOWNLOAD_LABEL = "Retry download";

/** Said when the browser could not be asked to open the downloads page. */
const OPEN_FAILED = "Could not open the downloads page in your browser.";

/**
 * Open the offered update's downloads page in the browser (#9111). The one
 * path behind every "Open downloads page": the popup, Settings ▸ Updates and
 * the failure toasts. Rejects when the page could not be opened.
 */
export async function openUpdateDownloads(): Promise<void> {
  const url = useAppStore.getState().updateInfo?.releaseUrl;
  if (!url) throw new Error(OPEN_FAILED);
  let opened = false;
  try {
    opened = await safeOpenExternal(url);
  } catch (err) {
    frontendLog("update", `Failed to open release URL: ${errorMessage(err)}`);
    throw new Error(OPEN_FAILED);
  }
  if (!opened) throw new Error(OPEN_FAILED);
}

/** {@link openUpdateDownloads} from a toast button: a failure toasts. */
function openDownloadsFromToast(testIdPrefix: string): void {
  openUpdateDownloads().catch((err: unknown) =>
    toast.failure({
      title: "Couldn't open the downloads page",
      reason: err,
      testId: `${testIdPrefix}-open-downloads-error-toast`,
    })
  );
}

/**
 * Toast an in-app update failure (#6898): one plain sentence and the next step
 * for its kind. A dropped download offers "Retry download" (calling `onRetry`);
 * a failure whose next step is the downloads page offers "Open downloads page"
 * (#9111), so the button the copy names is always on the toast — and, as an
 * error action, in Recent notifications. It is a {@link toast.failure} (#6972):
 * the title is the "Couldn't …" line from {@link describeAppUpdateError}, the
 * description says why and what next.
 */
export function reportAppUpdateFailure(
  err: unknown,
  fallback: "network" | "install",
  testIdPrefix: string,
  onRetry?: () => void
): void {
  const { kind } = toAppUpdateError(err, fallback);
  const copy = describeAppUpdateError(kind);
  const action =
    copy.retryable && onRetry
      ? { label: RETRY_DOWNLOAD_LABEL, onClick: onRetry, testId: `${testIdPrefix}-retry` }
      : copy.downloadsPage
        ? {
            label: OPEN_DOWNLOADS_LABEL,
            onClick: () => openDownloadsFromToast(testIdPrefix),
            testId: `${testIdPrefix}-open-downloads`,
          }
        : undefined;
  toast.failure({
    title: copy.title,
    reason: `${copy.summary} ${copy.nextStep}`,
    testId: `${testIdPrefix}-error-toast`,
    action,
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
