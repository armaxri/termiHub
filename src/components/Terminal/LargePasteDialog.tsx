import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/ui";
import { resolveUiLocale } from "@/utils/locale";
import {
  canPasteAsOneLine,
  countPasteLines,
  pastePreview,
  type PasteConfirmDetails,
  type PasteConfirmKind,
} from "./pasteSafety";
import "./LargePasteDialog.css";

export type { PasteConfirmDetails };

interface LargePasteDialogProps {
  open: boolean;
  charCount: number;
  /**
   * Set (> 1) for a multi-line paste that broadcast input would send to several
   * terminals at once (#3443). The dialog then leads with the target count.
   */
  broadcastTargetCount?: number;
  /** The paste text and why it asks (#6748); without it only the size is shown. */
  details?: PasteConfirmDetails;
  onConfirm: () => void;
  /** Paste with line breaks replaced by spaces; offered when set and the text allows it. */
  onConfirmOneLine?: () => void;
  /**
   * Turn the multi-line paste warning off. Offered as "Don't ask again" on a
   * multi-line confirmation and called when the user pastes with it ticked.
   */
  onDisableMultiLineWarning?: () => void;
  onCancel: () => void;
}

/** "1 line" / "12 lines", grouped for the UI locale. */
function linesLabel(count: number, locale: string): string {
  return `${count.toLocaleString(locale)} ${count === 1 ? "line" : "lines"}`;
}

/** Title, message and confirm label for one confirmation. */
function dialogText(
  kind: PasteConfirmKind | undefined,
  chars: string,
  lines: string | undefined,
  target: string,
  broadcastTargetCount: number | undefined
): { title: string; message: string; confirmLabel: string } {
  if (kind === "broadcast" || (broadcastTargetCount !== undefined && broadcastTargetCount > 1)) {
    const size = lines ? `${lines}, ${chars} characters` : `${chars} characters`;
    return {
      title: `Paste to ${broadcastTargetCount} terminals?`,
      message: `Broadcast is on: this multi-line paste (${size}) will be sent to ${broadcastTargetCount} terminals at once, and each line may run as a command on every one of them.`,
      confirmLabel: `Paste to ${broadcastTargetCount} terminals`,
    };
  }
  if (kind === "multi-line") {
    return {
      title: `Paste ${lines} into ${target}?`,
      message: `Bracketed paste is off in this terminal, so each line runs as a command as it arrives.`,
      confirmLabel: "Paste",
    };
  }
  return {
    title: "Large paste",
    message: lines
      ? `You are about to paste ${chars} characters (${lines}) into ${target}. Are you sure?`
      : `You are about to paste ${chars} characters into the terminal. Are you sure?`,
    confirmLabel: "Paste",
  };
}

/**
 * Confirmation dialog shown before a risky paste: a multi-line paste into a
 * terminal with bracketed paste off (each line runs as it arrives, #6748), text
 * larger than the threshold, or a multi-line paste that broadcast input would
 * fan out to several terminals (#3443). It names the line count and the
 * receiving terminal, previews the first lines, and offers "Paste as one line".
 * Composes the shared {@link ConfirmDialog} primitive so it inherits the
 * safe-default focus/Enter wiring (Cancel focused on open) and standard footer.
 */
export function LargePasteDialog({
  open,
  charCount,
  broadcastTargetCount,
  details,
  onConfirm,
  onConfirmOneLine,
  onDisableMultiLineWarning,
  onCancel,
}: LargePasteDialogProps) {
  const [dontAskAgain, setDontAskAgain] = useState(false);
  useEffect(() => {
    if (open) setDontAskAgain(false);
  }, [open]);

  const locale = resolveUiLocale();
  const chars = charCount.toLocaleString(locale);
  const lineCount = details ? countPasteLines(details.text) : undefined;
  const lines = lineCount !== undefined ? linesLabel(lineCount, locale) : undefined;
  const target = details?.targetName || "this terminal";
  const kind = details?.kind;
  const isBroadcast =
    kind === "broadcast" || (broadcastTargetCount !== undefined && broadcastTargetCount > 1);
  const { title, message, confirmLabel } = dialogText(
    kind,
    chars,
    lines,
    target,
    broadcastTargetCount
  );
  const preview =
    details && lineCount !== undefined && lineCount > 1 ? pastePreview(details.text) : null;
  const offerOptOut = kind === "multi-line" && onDisableMultiLineWarning !== undefined;
  const optOutIfTicked = () => {
    if (offerOptOut && dontAskAgain) onDisableMultiLineWarning?.();
  };
  const oneLineAction =
    details && onConfirmOneLine
      ? {
          label: "Paste as one line",
          testIdSuffix: "one-line",
          disabled: !canPasteAsOneLine(details.text),
          onClick: () => {
            optOutIfTicked();
            onConfirmOneLine();
          },
        }
      : null;

  return (
    <ConfirmDialog
      open={open}
      title={title}
      variant={isBroadcast || kind === "multi-line" ? "warn" : "default"}
      message={<p className="large-paste__message">{message}</p>}
      confirmLabel={confirmLabel}
      confirmVariant={isBroadcast ? "danger" : "primary"}
      testIdBase="large-paste"
      data-testid="large-paste-dialog"
      secondaryActions={oneLineAction ? [oneLineAction] : undefined}
      dontAskAgain={
        offerOptOut
          ? {
              checked: dontAskAgain,
              onChange: setDontAskAgain,
              label: "Don't ask again for multi-line pastes",
            }
          : undefined
      }
      onConfirm={() => {
        optOutIfTicked();
        onConfirm();
      }}
      onCancel={onCancel}
    >
      {preview && (
        <>
          <pre
            className="large-paste__preview"
            aria-label="Paste preview"
            data-testid="large-paste-preview"
          >
            {preview.lines.join("\n")}
          </pre>
          {preview.more > 0 && (
            <p className="large-paste__more" data-testid="large-paste-more">
              …and {linesLabel(preview.more, locale)} more
            </p>
          )}
        </>
      )}
    </ConfirmDialog>
  );
}
