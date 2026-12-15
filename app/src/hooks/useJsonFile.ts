import { useCallback } from "react";
import { save, open } from "@/services/nativeDialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { saveExportFile } from "@/services/api";
import { toast } from "@/components/ui";

/** The single `*.json` filter every flat-sidebar file dialog uses. */
const JSON_FILTERS = [{ name: "JSON", extensions: ["json"] }];

/** Options for a single export invocation returned by {@link useJsonFileExport}. */
export interface JsonFileExportOptions {
  /** Suggested filename for the native save dialog (e.g. `termihub-macros.json`). */
  defaultPath: string;
  /**
   * The JSON text to write, or a (possibly async) factory that produces it. A
   * factory lets callers defer serialization / a backend round-trip until the
   * export actually runs, and keeps any error it throws inside the shared
   * try/catch so it surfaces the standard "Failed to export …" toast.
   */
  content: string | (() => string | Promise<string>);
  /** Success toast shown after the file is written (caller-specific wording). */
  successMessage: string;
  /**
   * Called after the file was written and the success toast shown — e.g. to
   * surface non-fatal warnings the content factory collected. Not called when
   * the dialog is cancelled or the export fails.
   */
  onWritten?: () => void;
}

/**
 * The shared "export entities to a user-chosen JSON file" flow: open the native
 * save dialog, save the content atomically (#7687), and toast success — or, on failure, a
 * `Failed to export <entityLabel>: <message>` error toast. A cancelled dialog
 * returns before any write and is a silent no-op (no toast), matching the
 * previous inline `writeMacrosToFile` / `writeWorkflowsToFile` /
 * `WorkspaceSidebar.handleExport` implementations.
 *
 * @param entityLabel Plural entity noun for the error toast (e.g. `"macros"`).
 */
export function useJsonFileExport(
  entityLabel: string
): (options: JsonFileExportOptions) => Promise<void> {
  return useCallback(
    async ({
      defaultPath,
      content,
      successMessage,
      onWritten,
    }: JsonFileExportOptions): Promise<void> => {
      try {
        const text = typeof content === "function" ? await content() : content;
        const filePath = await save({ defaultPath, filters: JSON_FILTERS });
        if (!filePath) return;
        // Atomic and verified (#7687): a failed save keeps the file that was there.
        await saveExportFile(filePath, text, { private: false });
        // toast-policy: no-in-place-surface — the export is a file on disk
        toast.success(successMessage);
        onWritten?.();
      } catch (err) {
        toast.failure({ title: `Couldn't export ${entityLabel}`, reason: err });
      }
    },
    [entityLabel]
  );
}

/**
 * The shared "import entities from a user-chosen JSON file" flow: open the native
 * open dialog, read the file, and hand its text to `onParsed`. A cancelled dialog
 * returns before any read and is a silent no-op. Any error thrown while reading
 * or inside `onParsed` surfaces a `Failed to import <entityLabel>: <message>`
 * error toast.
 *
 * The success feedback lives in `onParsed` (not this hook) because it diverges
 * per entity — a plain count toast for macros, a security-surfacing toast for
 * workflows carrying local-process steps, a reload-then-count for workspaces.
 * The parse/count/toast therefore stays caller-owned; only the
 * dialog + read + error handling are shared.
 *
 * @param entityLabel Plural entity noun for the error toast (e.g. `"macros"`).
 */
export function useJsonFileImport(
  entityLabel: string
): (onParsed: (json: string) => void | Promise<void>) => Promise<void> {
  return useCallback(
    async (onParsed: (json: string) => void | Promise<void>): Promise<void> => {
      const filePath = await open({ multiple: false, filters: JSON_FILTERS });
      if (!filePath || Array.isArray(filePath)) return;
      try {
        const json = await readTextFile(filePath);
        await onParsed(json);
      } catch (err) {
        toast.failure({ title: `Couldn't import ${entityLabel}`, reason: err });
      }
    },
    [entityLabel]
  );
}
