import { useEffect, useState } from "react";
import { Check, SkipForward } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { BLOCKED_GLYPH } from "@/components/Sidebar/wordMark";
import { Button, Modal } from "@/components/ui";
import {
  describeLeftOut,
  type AutomationImport,
  type ImportedEntry,
} from "@/services/automationFileIo";
import { EXPERIMENTAL_SETTING_PATH } from "@/utils/experimentalSetting";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { LOCAL_PROGRAMS_SETTING_PATH } from "@/utils/localProcessGate";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { useAppStore } from "@/store/appStore";
import "./AutomationImportDialog.css";

/** Props for {@link AutomationImportDialog}. */
export interface AutomationImportDialogProps {
  /** What was imported; `null` closes the dialog. */
  result: AutomationImport | null;
  onClose: () => void;
  /** Show the imported automations in their list. */
  onShow: () => void;
}

/** What the summary says came in, by {@link importEntryState}. */
const IMPORTED_AS = {
  partly: "imported in part",
  fix: "imported, with a step to fix",
  imported: "imported",
} as const;

/** The switches a local program of an imported automation waits for. */
export interface LocalProgramSwitches {
  /** Settings ▸ General ▸ Allow experimental features. */
  experimental: boolean;
  /** Settings ▸ Local programs ▸ Allow automations to run local programs (#6677). */
  localPrograms: boolean;
}

/** What the dialog says about a local program: the switch still off, or the question. */
function localProgramNote({ experimental, localPrograms }: LocalProgramSwitches): string {
  if (!experimental) {
    return `Runs a program on this computer: not until you turn on ${EXPERIMENTAL_SETTING_PATH} and allow the program.`;
  }
  if (!localPrograms) {
    return `Runs a program on this computer: not until you turn on ${LOCAL_PROGRAMS_SETTING_PATH}.`;
  }
  return "Runs a program on this computer: termiHub asks you before it runs the program.";
}

/** The Settings page of the switch a local program still waits for, or `null`. */
export function localProgramSettingPage({
  experimental,
  localPrograms,
}: LocalProgramSwitches): "general" | "local-programs" | null {
  if (!experimental) return "general";
  return localPrograms ? null : "local-programs";
}

/** What to know about one imported automation, a sentence each. */
export function importEntryNotes(entry: ImportedEntry, switches: LocalProgramSwitches): string[] {
  const notes: string[] = [];
  if (entry.leftOut.length > 0) {
    notes.push(
      `Left out ${describeLeftOut(entry.leftOut)}. It may do less, or something else, than the ` +
        "original: check it before you run it. Its row says so until you have saved it."
    );
  }
  if (entry.triggersOff.length > 0) {
    notes.push(`Triggers off: ${entry.triggersOff.join(", ")}. Turn them on in its row.`);
  }
  if (entry.localProcess) {
    notes.push(localProgramNote(switches));
  }
  for (const path of entry.removedScriptPaths) {
    notes.push(
      `Read its script from ${path}: the path was removed, the script text in the step is used.`
    );
  }
  for (const kept of entry.runsKept ?? []) {
    notes.push(`Runs “${kept}” of your library: the one in the file was skipped.`);
  }
  for (const runs of entry.outside) {
    notes.push(
      runs === null
        ? "Runs an automation that is not in the file: choose one in its step, or that step fails."
        : `Runs “${runs}” of your library: it is not in the file.`
    );
  }
  return notes;
}

/**
 * How an imported automation came in: in part (something was left out), with a
 * step that fails until the user chooses its automation (#6249, files-1), or
 * whole and ready.
 */
export function importEntryState(entry: ImportedEntry): "partly" | "fix" | "imported" {
  if (entry.leftOut.length > 0) return "partly";
  return entry.outside.includes(null) ? "fix" : "imported";
}

/** The entries with something to fix first, each group in the file's order. */
export function attentionFirst(entries: readonly ImportedEntry[]): ImportedEntry[] {
  const fine = (e: ImportedEntry) => (importEntryState(e) === "imported" ? 1 : 0);
  return [...entries].sort((a, b) => fine(a) - fine(b));
}

/**
 * What became of the automations of the file that already existed (#6213, #6224):
 * how many came in as "(imported)" copies, replaced the one there, or were
 * skipped; `null` when every name was free.
 */
export function importCopiesSummary(
  entries: readonly ImportedEntry[],
  skipped: readonly string[] = []
): string | null {
  const copies = entries.filter((e) => e.renamedFrom !== undefined).length;
  const replaced = entries.filter((e) => e.replaced).length;
  if (copies + replaced + skipped.length === 0) return null;
  const parts: string[] = [];
  if (copies > 0) {
    const how =
      copies === 1
        ? "it was added as a copy with “(imported)” in its name"
        : "they were added as copies with “(imported)” in their names";
    parts.push(`${copies} already existed, so ${how}.`);
  }
  if (replaced > 0) {
    parts.push(
      replaced === 1
        ? "1 replaced the automation of that name in your library."
        : `${replaced} replaced the automations of those names in your library.`
    );
  }
  if (skipped.length > 0) {
    parts.push(`${skipped.length} ${skipped.length === 1 ? "was" : "were"} skipped.`);
  }
  if (replaced === 0) parts.push("Your automations were not changed.");
  return parts.join(" ");
}

/**
 * What an import of automations brought in (#5818, slice 11): how many of how
 * many, and for each what was imported, left out, switched off or refused.
 */
export function AutomationImportDialog({ result, onClose, onShow }: AutomationImportDialogProps) {
  // Keep the text while the dialog fades out.
  const [shown, setShown] = useState(result);
  useEffect(() => {
    if (result) setShown(result);
  }, [result]);
  const current = result ?? shown;
  const settings = useProjectedSettings();
  const switches: LocalProgramSwitches = {
    experimental: settings.experimentalFeaturesEnabled ?? false,
    localPrograms: settings.workflowLocalProcessEnabled ?? false,
  };
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const entries = current?.entries ?? [];
  // A way to the switch the note names, not only its path (live review 2026-11-28).
  const settingPage = entries.some((e) => e.localProcess)
    ? localProgramSettingPage(switches)
    : null;
  const openSetting = settingPage && (
    <Button
      variant="secondary"
      onClick={() => {
        openSettingsTab({ category: settingPage });
        onClose();
      }}
      data-testid="automation-import-open-setting"
    >
      {settingPage === "general" ? "Open general settings" : "Open security settings"}
    </Button>
  );
  const refused = current?.refused ?? [];
  const skipped = current?.skipped ?? [];
  const copiesSummary = importCopiesSummary(entries, skipped);
  const count = entries.length;
  const total = count + refused.length;
  const title =
    count === 0
      ? "Nothing was imported"
      : refused.length > 0
        ? `Imported ${count} of ${total} automations`
        : `Imported ${count} automation${count === 1 ? "" : "s"}`;

  return (
    <Modal
      open={result !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={title}
      size="md"
      data-testid="automation-import-dialog"
      footer={
        count === 0 ? (
          <Button variant="primary" onClick={onClose} data-testid="automation-import-close">
            Close
          </Button>
        ) : (
          <>
            {openSetting}
            <Button variant="secondary" onClick={onClose} data-testid="automation-import-close">
              Close
            </Button>
            <Button variant="primary" onClick={onShow} data-testid="automation-import-show">
              Show in sidebar
            </Button>
          </>
        )
      }
    >
      {copiesSummary && (
        <p className="automation-import__summary" data-testid="automation-import-copies">
          {copiesSummary}
        </p>
      )}
      {total + skipped.length === 0 ? (
        <p data-testid="automation-import-names">The file holds no automations.</p>
      ) : (
        // One block per automation, what came in first.
        <ul className="automation-import" data-testid="automation-import-names">
          {/* What needs the user first, then what came in ready (files-1). */}
          {attentionFirst(entries).map((entry) => {
            const notes = importEntryNotes(entry, switches);
            const state = importEntryState(entry);
            return (
              <li
                key={entry.automation.id}
                className="automation-import__entry"
                data-testid={`automation-import-entry-${entry.automation.name}`}
                data-state={state}
              >
                {state === "imported" ? (
                  <Check size={ICON_SIZE.sm} aria-hidden="true" />
                ) : (
                  <MEANING_ICONS.warning
                    className={MEANING_TONE_CLASS.warning}
                    size={ICON_SIZE.sm}
                    aria-hidden="true"
                  />
                )}
                <div>
                  <p>
                    <strong>{entry.automation.name}</strong>: {IMPORTED_AS[state]}
                    {entry.renamedFrom !== undefined &&
                      ` as a copy, because “${entry.renamedFrom}” is already in your library`}
                    {entry.replaced && ", in place of the one in your library"}
                    {entry.folder !== undefined && `, into the folder “${entry.folder}”`}
                  </p>
                  {notes.length > 0 && (
                    <ul className="automation-import__notes">
                      {notes.map((note) => (
                        <li key={note}>{note}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </li>
            );
          })}
          {skipped.map((name) => (
            <li
              key={`skipped-${name}`}
              className="automation-import__entry"
              data-testid={`automation-import-skipped-${name}`}
              data-state="skipped"
            >
              <SkipForward size={ICON_SIZE.sm} aria-hidden="true" />
              <div>
                <p>
                  <strong>{name}</strong>: skipped, the one in your library was kept
                </p>
              </div>
            </li>
          ))}
          {refused.map(({ name, kind }, i) => (
            <li
              key={`refused-${i}`}
              className="automation-import__entry"
              data-testid={`automation-import-refused-${name}`}
              data-state="refused"
            >
              <BLOCKED_GLYPH size={ICON_SIZE.sm} aria-hidden="true" />
              <div>
                <p>
                  <strong>{name}</strong>: not imported
                </p>
                <ul className="automation-import__notes">
                  <li>
                    It needs a newer termiHub ({kind}). Update termiHub, then import the file again.
                    {count > 0 && " What came in now is then there twice: delete the copies."}
                  </li>
                </ul>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
