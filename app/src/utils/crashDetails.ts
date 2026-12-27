/**
 * The text a crash screen's "Copy error details" puts on the clipboard (#7018):
 * what crashed, the build-info block, the error message, its stack and React's
 * component stack, run through the same redaction as every other way out of the app
 * ({@link redactForExport}, #7017).
 */

import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { loadAppInfo } from "@/hooks/useAppInfo";
import { buildInfoLines } from "@/services/helpLinks";
import { getPlatform } from "@/utils/platform";
import { redactForExport } from "@/utils/exportRedaction";

/** What a crash screen knows about the crash it shows. */
export interface CrashDetails {
  /** What crashed, in the screen's own words ("The Connections sidebar crashed"). */
  title: string;
  /** The caught render error. */
  error: Error;
  /** React's component stack for the throw, when the boundary got one. */
  componentStack?: string | null;
}

/** Which step of a copy failed: redaction copies nothing, so it is told apart. */
export type CrashCopyStage = "redact" | "clipboard";

/** A failed "Copy error details", naming the step that failed. */
export class CrashCopyError extends Error {
  constructor(
    readonly stage: CrashCopyStage,
    readonly cause: unknown
  ) {
    super(stage === "redact" ? "redaction failed" : "clipboard write failed");
    this.name = "CrashCopyError";
  }
}

/**
 * Lay the crash out as plain text, unredacted. Only {@link copyCrashDetails}
 * may let it leave the app.
 *
 * @param details - The crash.
 * @param buildInfo - The build-info block (#7020), or `null` when it is unknown.
 * @returns The details, one section after the other.
 */
export function formatCrashDetails(details: CrashDetails, buildInfo: string | null): string {
  const { title, error, componentStack } = details;
  const sections = [
    title,
    buildInfo ?? "Build info: unknown",
    `Error: ${error.message || error.name || "Unknown error"}`,
  ];
  if (error.stack) sections.push(`Stack:\n${error.stack.trim()}`);
  if (componentStack?.trim()) sections.push(`Component stack:\n${componentStack.trim()}`);
  return sections.join("\n\n");
}

/** Stack lines a problem report keeps, so the issue form's link stays short. */
export const REPORT_STACK_LINES = 12;

/**
 * Lay the crash out for a problem report (#9372), unredacted: what crashed, the
 * error message and the top of its stack. The build info goes in the report's
 * own Environment field. Only {@link crashReportText} may let it leave the app.
 *
 * @param details - The crash.
 * @returns The lines the report's description is prefilled with.
 */
export function formatCrashReport(details: CrashDetails): string {
  const { title, error } = details;
  const sections = [title, `Error: ${error.message || error.name || "Unknown error"}`];
  const stack = error.stack?.trim().split("\n") ?? [];
  if (stack.length > 0) {
    const kept = stack.slice(0, REPORT_STACK_LINES);
    if (stack.length > kept.length) kept.push("…");
    sections.push(`Stack:\n${kept.join("\n")}`);
  }
  return sections.join("\n\n");
}

/**
 * The crash as a problem report includes it (#9372), through the same
 * redaction as {@link copyCrashDetails}. There is no unredacted fallback.
 *
 * @param details - The crash.
 * @returns The redacted report text.
 * @throws When redaction fails.
 */
export async function crashReportText(details: CrashDetails): Promise<string> {
  return await redactForExport(formatCrashReport(details));
}

/**
 * The build-info block every screen shows and copies (#7020), or `null` when
 * the build info cannot be read.
 */
async function buildInfoLine(): Promise<string | null> {
  try {
    return buildInfoLines(await loadAppInfo(), getPlatform()).join("\n");
  } catch {
    return null;
  }
}

/**
 * Copy the crash's details, redacted. When redaction fails nothing is copied:
 * there is no fallback to the unredacted text.
 *
 * @param details - The crash.
 * @throws {@link CrashCopyError} naming the step that failed.
 */
export async function copyCrashDetails(details: CrashDetails): Promise<void> {
  const text = formatCrashDetails(details, await buildInfoLine());
  let redacted: string;
  try {
    redacted = await redactForExport(text);
  } catch (err) {
    throw new CrashCopyError("redact", err);
  }
  try {
    // Tauri clipboard plugin: navigator.clipboard rejects on macOS/WKWebView
    // when the window is not focused (#4327).
    await writeText(redacted);
  } catch (err) {
    throw new CrashCopyError("clipboard", err);
  }
}
