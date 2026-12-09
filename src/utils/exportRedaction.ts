/**
 * The one redaction every way out of the app goes through (#7017): Log Viewer
 * copy and save, the build-info block's Copy, the crash report viewer's Copy,
 * the crash screens' Copy error details and the prefilled issue form (#7020).
 * The diagnostics zip, and its per-file preview, run the same
 * backend pass, so all of them mask the same identifiers and say so with the
 * same sentence ({@link MASKED_IDENTIFIERS_NOTE}).
 */

import { redactDiagnosticText } from "@/services/api";
import { redactLogText } from "@/utils/redactLogText";

/**
 * What every way out of the app masks, in one sentence. Shown by the Log Viewer,
 * Report a problem, Settings ▸ Diagnostics and Export diagnostics.
 */
export const MASKED_IDENTIFIERS_NOTE =
  "Secrets, host names, IP addresses, usernames and home paths are masked.";

/**
 * Mask `text` before it leaves the app: the frontend secret shapes first
 * ({@link redactLogText}), then the backend diagnostics redactor, which also
 * masks host names, IP addresses, usernames and home paths.
 *
 * Rejects when the backend pass fails. Callers must then not copy or save
 * anything: there is no fallback to the partly redacted text.
 *
 * @param text - Free text about to be copied or saved.
 * @returns The text with every recognised secret and identifier masked.
 */
export async function redactForExport(text: string): Promise<string> {
  return await redactDiagnosticText(redactLogText(text));
}
