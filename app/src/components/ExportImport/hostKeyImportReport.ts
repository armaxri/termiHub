import { toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import type { HostKeyImportResult } from "@/types/connection";
import { failureListText, failureReasonLine, parseNamedFailure } from "@/utils/failureList";

/** The app a host-key import trusts keys from. */
export type HostKeySource = "PuTTY" | "MobaXterm";

/**
 * Surface the outcome of a PuTTY or MobaXterm host-key import (#4852, #6583,
 * #7197): how many keys are trusted now, and one failure toast for the keys
 * that were not, naming each with its reason. Raise it once the dialog closed.
 */
export function reportHostKeys(result: HostKeyImportResult, source: HostKeySource): void {
  const n = result.imported;
  if (n > 0) {
    // toast-policy: off-screen — the trusted host keys are not listed here
    toast.success(
      n === 1
        ? tf("import.hostKeys.trusted.one", { source })
        : tf("import.hostKeys.trusted", { count: n, source })
    );
  }
  const skipped = result.skipped.map(parseNamedFailure);
  if (skipped.length === 0) return;
  const { list, details } = failureListText(skipped);
  toast.failure({
    title:
      skipped.length === 1
        ? t("import.hostKeys.skipped.one")
        : tf("import.hostKeys.skipped", { count: skipped.length }),
    reason: list,
    details,
    testId: "import-host-keys-skipped-toast",
  });
}

/** Surface a host-key import that failed as a whole. Raise it once the dialog closed. */
export function reportHostKeyImportFailed(err: unknown, source: HostKeySource): void {
  toast.failure({
    title: tf("import.hostKeys.failed", { source }),
    reason: failureReasonLine(err),
    testId: "import-host-keys-failed-toast",
  });
}
