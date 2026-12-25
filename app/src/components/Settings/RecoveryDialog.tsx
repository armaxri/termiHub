/**
 * Dialog shown at startup when config files needed attention while loading.
 *
 * Two kinds of warning share it (#8571):
 * - `recovered`: a corrupt file was repaired or reset and its original backed
 *   up. Lists what was done, with expandable technical details.
 * - `newerVersion`: a file was saved by a newer termiHub. Nothing was changed;
 *   this older build leaves it alone. It reads as "your data is safe, this
 *   version is too old" with the warning glyph, and offers the one way forward:
 *   get the latest version (the same check as About ▸ Check for updates, whose
 *   result shows in the Updates view) or show the data folder.
 *
 * When both kinds occur, each gets its own heading.
 */

import { useState } from "react";
import { FolderOpen } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Modal, Button, Disclosure, InlineStatus } from "@/components/ui";
import { RecoveryWarning } from "@/types/connection";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import { getConfigDir, localOpenFolder } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { frontendWarn } from "@/utils/frontendLog";
import { fileManagerActionLabel } from "@/utils/platform";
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

function WarningList({ warnings, testId }: { warnings: RecoveryWarning[]; testId: string }) {
  return (
    <ul className="recovery-dialog__warnings" data-testid={testId}>
      {warnings.map((warning, i) => (
        <li key={i} className="recovery-dialog__warning">
          <span className="recovery-dialog__file-name">{warning.fileName}</span>
          <span className="recovery-dialog__message">{warning.message}</span>
          {warning.details && (
            <Disclosure className="recovery-dialog__details" summary="Technical details">
              <code className="recovery-dialog__raw">{warning.details}</code>
            </Disclosure>
          )}
        </li>
      ))}
    </ul>
  );
}

export function RecoveryDialog({ open, onOpenChange, warnings }: RecoveryDialogProps) {
  const checkForUpdates = useAppStore((s) => s.checkForUpdates);
  const openOverlayView = useAppStore((s) => s.openOverlayView);
  const [folderError, setFolderError] = useState<string | null>(null);

  if (warnings.length === 0) return null;

  const newer = warnings.filter((w) => w.kind === "newerVersion");
  const recovered = warnings.filter((w) => w.kind !== "newerVersion");
  const both = newer.length > 0 && recovered.length > 0;
  // Only real damage earns the failure glyph; a newer file alone is a warning.
  const tone = recovered.length > 0 ? "failure" : "warning";
  const TitleIcon = MEANING_ICONS[tone];
  const title =
    recovered.length > 0 ? "Configuration recovery" : "This termiHub is older than your data";

  // The same manual check as About ▸ Check for updates; the Updates view then
  // shows its result with the download or install action (#8409).
  const getLatest = () => {
    onOpenChange(false);
    void checkForUpdates(true);
    openOverlayView("updates");
  };

  const showDataFolder = async () => {
    setFolderError(null);
    try {
      await localOpenFolder(await getConfigDir());
    } catch (err) {
      frontendWarn("settings", `opening the data folder failed: ${errorMessage(err)}`);
      setFolderError(`Couldn't open the folder: ${errorMessage(err)}`);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      data-testid="recovery-dialog"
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
        newer.length > 0 ? (
          <>
            <Button
              variant="secondary"
              icon={<FolderOpen size={ICON_SIZE.xs} aria-hidden="true" />}
              onClick={() => void showDataFolder()}
              data-testid="recovery-dialog-show-folder"
            >
              {fileManagerActionLabel()}
            </Button>
            <Button
              variant="secondary"
              onClick={() => onOpenChange(false)}
              data-testid="recovery-dialog-close"
            >
              Close
            </Button>
            <Button
              variant="primary"
              icon={<MEANING_ICONS.update size={ICON_SIZE.xs} aria-hidden="true" />}
              onClick={getLatest}
              data-testid="recovery-dialog-get-latest"
            >
              Get the latest version
            </Button>
          </>
        ) : (
          <Button
            variant="primary"
            onClick={() => onOpenChange(false)}
            data-testid="recovery-dialog-close"
          >
            Close
          </Button>
        )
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
            <WarningList warnings={newer} testId="recovery-dialog-newer-list" />
            <InlineStatus
              kind="error"
              message={folderError}
              testId="recovery-dialog-folder-error"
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
                Repaired
              </h3>
            )}
            <p className="recovery-dialog__description">
              Some configuration files were corrupt and have been repaired. A backup of the original
              files has been saved.
            </p>
            <WarningList warnings={recovered} testId="recovery-dialog-recovered-list" />
          </section>
        )}
      </div>
    </Modal>
  );
}
