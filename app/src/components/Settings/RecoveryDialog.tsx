/**
 * Dialog shown at startup when config files needed attention while loading.
 *
 * Two kinds of warning share it (#8571):
 * - attention rows (repaired, reset, unavailable, restore failed or another
 *   notice): what happened to each file, with expandable technical details.
 *   The lead sentence is derived from the rows, so it never contradicts one
 *   (#9370). A row that names a backup shows where it is and offers to show
 *   its folder; a feature that is off until restart offers "Restart termiHub"
 *   through the shared restart guard.
 * - `newerVersion`: a file was saved by a newer termiHub. Nothing was changed;
 *   this older build leaves it alone. It reads as "your data is safe, this
 *   version is too old" with the warning glyph, and offers the one way forward:
 *   get the latest version (the same check as About ▸ Check for updates, whose
 *   result shows in the Updates view) or show the data folder.
 *
 * Each row's tone follows its kind (#9803): a reset or a failed restore is a
 * failure, the rest are warnings. When every attention row shares one kind,
 * the lead says what happened and the rows show only the file, its backup and
 * the technical details.
 *
 * When both kinds occur, each gets its own heading. The folder actions sit on
 * the rows they belong to, so the footer holds only Close and the one primary
 * action and fits one row at the minimum window (#9667).
 */

import { useRef, useState } from "react";
import { FolderOpen, RotateCcw } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import {
  Callout,
  Modal,
  Button,
  Disclosure,
  InlineStatus,
  type CalloutTone,
} from "@/components/ui";
import { RecoveryWarning } from "@/types/connection";
import type { RecoveryWarningKind } from "@/types/generated/RecoveryWarningKind";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { fileManagerActionLabel } from "@/utils/platform";
import { parentDir } from "@/utils/paths";
import { confirmAppRestart } from "@/utils/appRestartGuard";
import { restartApp } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { useNewerDataActions } from "./useNewerDataActions";
import "./RecoveryDialog.css";

interface RecoveryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  warnings: RecoveryWarning[];
}

/** "a.json", "a.json and b.json", "a.json, b.json and c.json". */
function listNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** What a newer-version file means right now, in one paragraph. */
export function newerVersionSummary(warnings: RecoveryWarning[]): string {
  const names = [...new Set(warnings.map((w) => w.fileName))];
  const one = names.length === 1;
  return (
    `${listNames(names)} ${one ? "was" : "were"} saved by a newer termiHub. ` +
    `Nothing was changed or lost. Until you update, ${one ? "its" : "their"} contents are ` +
    `not shown here and nothing is saved over ${one ? "it" : "them"}.`
  );
}

type AttentionKind = Exclude<RecoveryWarningKind, "newerVersion">;

/** The lead and the section heading when every row shares one kind (#9370). */
const ATTENTION_WORDS: Record<AttentionKind, { lead: string; heading: string }> = {
  repaired: {
    lead: "Some configuration files were corrupt and have been repaired.",
    heading: "Repaired",
  },
  reset: {
    lead: "Some configuration files could not be used and were reset to defaults.",
    heading: "Reset to defaults",
  },
  unavailableUntilRestart: {
    lead: "Some features could not start and stay unavailable until termiHub restarts.",
    heading: "Unavailable until restart",
  },
  restoreFailed: {
    lead: "Restoring a backup did not complete.",
    heading: "Backup restore failed",
  },
  recovered: {
    lead: "Some files needed attention while termiHub started.",
    heading: "Needed attention",
  },
};

function attentionKind(warning: RecoveryWarning): AttentionKind {
  return warning.kind === "newerVersion" ? "recovered" : warning.kind;
}

/**
 * The lead sentence over the attention rows (#9370): the outcome they all
 * share, else a neutral one that lets each row say its own. It mentions a
 * backup only when a row has one.
 */
export function attentionLead(warnings: RecoveryWarning[]): string {
  const kinds = new Set(warnings.map(attentionKind));
  const [only] = kinds;
  const lead = kinds.size === 1 ? ATTENTION_WORDS[only].lead : ATTENTION_WORDS.recovered.lead;
  const backups = warnings.filter((w) => w.backupPath).length;
  if (backups === 0) return lead;
  return backups === 1
    ? `${lead} The original was backed up first; the file below shows where.`
    : `${lead} The originals were backed up first; each file below shows where.`;
}

/** The heading of the attention section when both sections show. */
function attentionHeading(warnings: RecoveryWarning[]): string {
  const kinds = new Set(warnings.map(attentionKind));
  const [only] = kinds;
  return kinds.size === 1 ? ATTENTION_WORDS[only].heading : ATTENTION_WORDS.recovered.heading;
}

/**
 * A row's tone follows what happened to its file (#9803), as the shared
 * Callout tones mean it (#9675): a file reset to defaults lost its contents and
 * a failed restore did not complete, so they are failures; everything else
 * (repaired, off until restart, recovered, saved by a newer termiHub) lost
 * nothing and is a warning.
 */
export function rowTone(warning: RecoveryWarning): CalloutTone {
  return warning.kind === "reset" || warning.kind === "restoreFailed" ? "danger" : "warning";
}

/**
 * Whether the lead already says what each attention row's sentence would
 * (#9803): every row shares one kind whose lead names the outcome. The
 * `recovered` lead is neutral, so its rows keep their own sentence.
 */
function leadSaysIt(warnings: RecoveryWarning[]): boolean {
  const kinds = new Set(warnings.map(attentionKind));
  return kinds.size === 1 && !kinds.has("recovered");
}

/** What a row is about: its file, or a readable name for a pseudo-file. */
function rowLabel(warning: RecoveryWarning): string {
  return warning.kind === "restoreFailed" ? "Backup restore" : warning.fileName;
}

function WarningList({
  warnings,
  testId,
  showMessage = true,
  onShowFolder,
}: {
  warnings: RecoveryWarning[];
  testId: string;
  /** `false` when a summary above already says what each row would (#9370). */
  showMessage?: boolean;
  /**
   * Shows the folder a row's file lives in; a row offers it when this returns
   * a handler. It is a row action, never a footer button (#9667).
   */
  onShowFolder?: (warning: RecoveryWarning) => (() => void) | undefined;
}) {
  return (
    <ul className="recovery-dialog__warnings" data-testid={testId}>
      {warnings.map((warning, i) => {
        const showFolder = onShowFolder?.(warning);
        return (
          <Callout
            as="li"
            key={i}
            tone={rowTone(warning)}
            title={
              <span className="recovery-dialog__row-head">
                <span className="recovery-dialog__file-name">{rowLabel(warning)}</span>
                {showFolder && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<FolderOpen size={ICON_SIZE.xs} aria-hidden="true" />}
                    onClick={showFolder}
                    data-testid="recovery-dialog-show-folder"
                  >
                    {fileManagerActionLabel()}
                  </Button>
                )}
              </span>
            }
          >
            {showMessage && <p>{warning.message}</p>}
            {warning.backupPath && (
              <p className="recovery-dialog__backup" data-testid="recovery-dialog-backup-path">
                Backup: <code className="recovery-dialog__path">{warning.backupPath}</code>
              </p>
            )}
            {warning.details && (
              <Disclosure className="recovery-dialog__details" summary="Technical details">
                <code className="recovery-dialog__raw">{warning.details}</code>
              </Disclosure>
            )}
          </Callout>
        );
      })}
    </ul>
  );
}

export function RecoveryDialog({ open, onOpenChange, warnings }: RecoveryDialogProps) {
  const { getLatest: openUpdates, showDataFolder, folderError } = useNewerDataActions();
  const [restartError, setRestartError] = useState<string | null>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);

  if (warnings.length === 0) return null;

  const newer = warnings.filter((w) => w.kind === "newerVersion");
  const recovered = warnings.filter((w) => w.kind !== "newerVersion");
  const both = newer.length > 0 && recovered.length > 0;
  const offersRestart = recovered.some((w) => w.kind === "unavailableUntilRestart");
  // Only real damage earns the failure glyph; a newer file alone is a warning.
  const tone = recovered.length > 0 ? "failure" : "warning";
  const TitleIcon = MEANING_ICONS[tone];
  const title =
    recovered.length > 0 ? "Configuration recovery" : "This termiHub is older than your data";

  const getLatest = () => {
    onOpenChange(false);
    openUpdates();
  };

  // The newer-data folder is the data folder; a backup's is where it went.
  const showFolder = (folder?: string) => {
    setRestartError(null);
    void showDataFolder(folder);
  };
  const newerRowFolder = () => () => showFolder();
  const backupRowFolder = (warning: RecoveryWarning) =>
    warning.backupPath ? () => showFolder(parentDir(warning.backupPath!)) : undefined;

  // The same guard as every other restart termiHub starts (#8569): each window
  // may object first. Cancel keeps the dialog open.
  const restart = async () => {
    setRestartError(null);
    try {
      if (!(await confirmAppRestart("restartToRecover"))) return;
      await restartApp();
    } catch (err) {
      setRestartError(`Couldn't restart termiHub: ${errorMessage(err)}`);
    }
  };

  // Restart leads only when there is no update to get.
  const restartIsPrimary = offersRestart && newer.length === 0;
  const restartButton = offersRestart && (
    <Button
      ref={restartIsPrimary ? primaryRef : undefined}
      variant={restartIsPrimary ? "primary" : "secondary"}
      icon={<RotateCcw size={ICON_SIZE.xs} aria-hidden="true" />}
      onClick={() => void restart()}
      data-testid="recovery-dialog-restart"
    >
      Restart termiHub
    </Button>
  );
  const closeIsPrimary = newer.length === 0 && !offersRestart;

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      data-testid="recovery-dialog"
      // The way forward takes focus, never a row action above it (#9667).
      initialFocusRef={primaryRef}
      title={
        <span className="recovery-dialog__title-row">
          <TitleIcon
            size={ICON_SIZE.lg}
            className={`recovery-dialog__icon ${MEANING_TONE_CLASS[tone]}`}
            data-testid={`recovery-dialog-icon-${tone}`}
          />
          {title}
        </span>
      }
      footer={
        <>
          {/* The primary is always rightmost (#9667). */}
          {!restartIsPrimary && restartButton}
          <Button
            ref={closeIsPrimary ? primaryRef : undefined}
            variant={closeIsPrimary ? "primary" : "secondary"}
            onClick={() => onOpenChange(false)}
            data-testid="recovery-dialog-close"
          >
            Close
          </Button>
          {restartIsPrimary && restartButton}
          {newer.length > 0 && (
            <Button
              ref={primaryRef}
              variant="primary"
              icon={<MEANING_ICONS.update size={ICON_SIZE.xs} aria-hidden="true" />}
              onClick={getLatest}
              data-testid="recovery-dialog-get-latest"
            >
              Get the latest version
            </Button>
          )}
        </>
      }
    >
      <div className="recovery-dialog__body">
        {newer.length > 0 && (
          <section className="recovery-dialog__section" data-testid="recovery-dialog-newer">
            {both && (
              <h3 className="recovery-dialog__heading">
                <MEANING_ICONS.warning
                  size={ICON_SIZE.sm}
                  className={MEANING_TONE_CLASS.warning}
                  aria-hidden="true"
                />
                Saved by a newer termiHub
              </h3>
            )}
            <p className="recovery-dialog__description" data-testid="recovery-dialog-newer-summary">
              {newerVersionSummary(newer)}
            </p>
            {/* The summary already says what each row's sentence would (#9370). */}
            <WarningList
              warnings={newer}
              testId="recovery-dialog-newer-list"
              showMessage={false}
              onShowFolder={newerRowFolder}
            />
          </section>
        )}
        {recovered.length > 0 && (
          <section className="recovery-dialog__section" data-testid="recovery-dialog-recovered">
            {both && (
              <h3 className="recovery-dialog__heading">
                <MEANING_ICONS.failure
                  size={ICON_SIZE.sm}
                  className={MEANING_TONE_CLASS.failure}
                  aria-hidden="true"
                />
                {attentionHeading(recovered)}
              </h3>
            )}
            <p
              className="recovery-dialog__description"
              data-testid="recovery-dialog-recovered-lead"
            >
              {attentionLead(recovered)}
            </p>
            <WarningList
              warnings={recovered}
              testId="recovery-dialog-recovered-list"
              // A single-kind lead already says it; a mixed one leaves it to each row.
              showMessage={!leadSaysIt(recovered)}
              onShowFolder={backupRowFolder}
            />
          </section>
        )}
        {/* One live region for whichever action failed last. */}
        <InlineStatus
          kind="error"
          message={restartError ?? folderError}
          testId="recovery-dialog-action-error"
        />
      </div>
    </Modal>
  );
}
