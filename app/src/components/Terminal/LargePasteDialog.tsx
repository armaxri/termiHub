import {
  Fragment,
  useCallback,
  useEffect,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { ConfirmDialog, ConfirmName } from "@/components/ui";
import { resolveUiLocale } from "@/utils/locale";
import {
  canPasteAsOneLine,
  controlCharLines,
  controlCharSegments,
  countPasteLines,
  hasControlChars,
  hasLineBreak,
  LARGE_PASTE_THRESHOLD,
  lineNumbersLabel,
  ONE_LINE_PASTE_MAX,
  pastePreview,
  pastePreviewRawLines,
  type PasteConfirmDetails,
  type PasteConfirmKind,
} from "./pasteSafety";
import "./LargePasteDialog.css";

export type { PasteConfirmDetails };

interface LargePasteDialogProps {
  open: boolean;
  charCount: number;
  /**
   * Set (> 1) when broadcast input would send the paste to several terminals at
   * once (#3443, #9115), whatever the kind. The dialog then names the reach
   * and the confirm button turns danger.
   */
  broadcastTargetCount?: number;
  /** The paste text and why it asks (#6748); without it only the size is shown. */
  details?: PasteConfirmDetails;
  onConfirm: () => void;
  /** Paste with line breaks replaced by spaces; offered when set and the text allows it. */
  onConfirmOneLine?: () => void;
  /**
   * Paste with the control characters removed ("Paste without control
   * characters", #7758); offered when set and the text holds any.
   */
  onConfirmWithoutControlChars?: () => void;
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

/**
 * Title, message and confirm label for one confirmation. Every kind asks one
 * question naming what is pasted and where ("Paste 11 lines into router-1?"),
 * then says in the message what makes it worth asking (#8365).
 */
function dialogText(
  kind: PasteConfirmKind | undefined,
  chars: string,
  lines: string | undefined,
  target: ReactNode,
  broadcastTargetCount: number | undefined,
  locale: string,
  multiLine: boolean,
  controlLines: number[]
): { title: ReactNode; message: string; confirmLabel: string } {
  if (kind === "control-chars") {
    // A multi-line paste names the lines that hold them (#10230).
    const where =
      multiLine && controlLines.length > 0 ? ` on ${lineNumbersLabel(controlLines, locale)}` : "";
    const many = broadcastTargetCount !== undefined && broadcastTargetCount > 1;
    return {
      title: many ? (
        `Paste control characters to ${broadcastTargetCount} terminals?`
      ) : (
        <>Paste control characters into {target}?</>
      ),
      message: `This paste holds control characters${where}, shown below as ␛, ^C and so on. The program may act on them instead of treating them as text: an ESC sequence can end a bracketed paste early and run the rest as commands.`,
      confirmLabel: many ? `Paste to ${broadcastTargetCount} terminals` : "Paste",
    };
  }
  const many = broadcastTargetCount !== undefined && broadcastTargetCount > 1;
  if (kind === "large" && many) {
    // A long paste from a broadcast source reaches every target (#9115).
    const threshold = LARGE_PASTE_THRESHOLD.toLocaleString(locale);
    return {
      title: `Paste ${chars} characters to ${broadcastTargetCount} terminals?`,
      message: `Broadcast is on: this paste of ${chars} characters will be sent to ${broadcastTargetCount} terminals at once. Pastes over ${threshold} characters ask first, so text copied by mistake does not land in the terminals.`,
      confirmLabel: `Paste to ${broadcastTargetCount} terminals`,
    };
  }
  if (kind === "broadcast" || many) {
    const size = lines ? `${lines}, ${chars} characters` : `${chars} characters`;
    // "multi-line" only when the text has a line break (#9115).
    const what = kind === "broadcast" || multiLine ? "this multi-line paste" : "this paste";
    const runs = kind === "broadcast" || multiLine ? "each line" : "it";
    return {
      title: `Paste to ${broadcastTargetCount} terminals?`,
      message: `Broadcast is on: ${what} (${size}) will be sent to ${broadcastTargetCount} terminals at once, and ${runs} may run as a command on every one of them.`,
      confirmLabel: `Paste to ${broadcastTargetCount} terminals`,
    };
  }
  if (kind === "multi-line") {
    return {
      title: (
        <>
          Paste {lines} into {target}?
        </>
      ),
      message: `Bracketed paste is off in this terminal, so each line runs as a command as it arrives.`,
      confirmLabel: "Paste",
    };
  }
  const threshold = LARGE_PASTE_THRESHOLD.toLocaleString(locale);
  return {
    title: (
      <>
        Paste {lines ?? `${chars} characters`} into {target}?
      </>
    ),
    message: `This paste is ${chars} characters long. Pastes over ${threshold} characters ask first, so text copied by mistake does not land in the terminal.`,
    confirmLabel: "Paste",
  };
}

/**
 * Confirmation dialog shown before a risky paste: a multi-line paste into a
 * terminal with bracketed paste off (each line runs as it arrives, #6748), text
 * larger than the threshold, or a multi-line paste that broadcast input would
 * fan out to several terminals (#3443), or a paste holding control characters
 * (#7758). It names the line count and the receiving terminal, previews every
 * line up to a cap in a numbered, scrolling box with control characters shown
 * visibly and their lines named (#10230), and offers "Paste as one
 * line" and "Paste without control characters".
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
  onConfirmWithoutControlChars,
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
  const controlLines = details ? controlCharLines(details.text) : [];
  const target = details?.targetName ? <ConfirmName text={details.targetName} /> : "this terminal";
  const kind = details?.kind;
  const isBroadcast =
    kind === "broadcast" || (broadcastTargetCount !== undefined && broadcastTargetCount > 1);
  const { title, message, confirmLabel } = dialogText(
    kind,
    chars,
    lines,
    target,
    broadcastTargetCount,
    locale,
    details ? hasLineBreak(details.text) : false,
    controlLines
  );
  const preview =
    details && lineCount !== undefined && (lineCount > 1 || kind === "control-chars")
      ? pastePreview(details.text)
      : null;
  // The preview lines again, split so each control character renders as its
  // own marked span (#7758); `preview.lines` holds the same text flattened.
  const previewSegments = preview
    ? pastePreviewRawLines(details!.text).map(controlCharSegments)
    : null;
  const gutterDigits = previewSegments ? String(previewSegments.length).length : 1;
  const firstControlLine = preview ? controlLines[0] : undefined;

  // Open the preview on the first line with a control character, so the one
  // that raised the warning is in view (#10230). Only the box scrolls: focus
  // stays on Cancel.
  // The dialog mounts its body after opening, so a callback ref (not an
  // effect) catches the box once its lines are in place.
  const previewRef = useCallback(
    (pre: HTMLPreElement | null) => {
      if (!pre || firstControlLine === undefined) return;
      const row = pre.querySelector<HTMLElement>(`[data-line="${firstControlLine}"]`);
      if (row) pre.scrollTop = Math.max(0, row.offsetTop - pre.clientHeight / 3);
    },
    [firstControlLine]
  );
  const offerOptOut = kind === "multi-line" && onDisableMultiLineWarning !== undefined;
  const optOutIfTicked = () => {
    if (offerOptOut && dontAskAgain) onDisableMultiLineWarning?.();
  };
  // Offered for text with line breaks only: joining a single line changes
  // nothing. Too long to join, it stays in view and says why (#8365).
  const oneLineAction =
    details && onConfirmOneLine && hasLineBreak(details.text)
      ? {
          label: "Paste as one line",
          testId: "large-paste-one-line",
          disabledReason: canPasteAsOneLine(details.text)
            ? undefined
            : `Too long to join into one line (over ${ONE_LINE_PASTE_MAX.toLocaleString(locale)} characters).`,
          onClick: () => {
            optOutIfTicked();
            onConfirmOneLine();
          },
        }
      : null;
  const stripAction =
    details && onConfirmWithoutControlChars && hasControlChars(details.text)
      ? {
          label: "Paste without control characters",
          testId: "large-paste-strip-control",
          onClick: onConfirmWithoutControlChars,
        }
      : null;
  const secondaryActions = [stripAction, oneLineAction].filter(
    (a): a is NonNullable<typeof a> => a !== null
  );

  return (
    <ConfirmDialog
      open={open}
      title={title}
      // Every paste confirmation carries the warning glyph (#8365).
      variant="warn"
      message={<p className="large-paste__message">{message}</p>}
      confirmLabel={confirmLabel}
      confirmVariant={isBroadcast ? "danger" : "primary"}
      testIdBase="large-paste"
      data-testid="large-paste-dialog"
      // "Paste without control characters" is long: the wide dialog keeps
      // the three buttons on one row instead of a column (#9863).
      size={stripAction ? "lg" : "md"}
      secondaryActions={secondaryActions.length > 0 ? secondaryActions : undefined}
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
            ref={previewRef}
            className="large-paste__preview"
            aria-label="Paste preview"
            data-testid="large-paste-preview"
            style={{ "--large-paste-gutter": `${gutterDigits}ch` } as CSSProperties}
          >
            {/* One block per line, numbered in a gutter (#10230): a long line
                wraps, and its continuation rows hang indented under it, so a
                wrapped line never reads as two (#8498). The number is drawn by
                CSS from data-line, so copying the preview copies only the
                paste; the line break stays in the text. */}
            {previewSegments!.map((segments, i) => {
              const control = segments.some((seg) => seg.control);
              return (
                <span
                  key={i}
                  className={`large-paste__line${control ? " large-paste__line--control" : ""}`}
                  data-line={i + 1}
                  data-testid="large-paste-preview-line"
                >
                  {segments.map((seg, j) =>
                    seg.control ? (
                      <span key={j} className="large-paste__control">
                        {seg.text}
                      </span>
                    ) : (
                      <Fragment key={j}>{seg.text}</Fragment>
                    )
                  )}
                  {i < previewSegments!.length - 1 && "\n"}
                </span>
              );
            })}
          </pre>
          {preview.more > 0 && (
            <p className="large-paste__more" data-testid="large-paste-more">
              {`…and ${preview.more.toLocaleString(locale)} more ${preview.more === 1 ? "line" : "lines"} not shown`}
            </p>
          )}
        </>
      )}
    </ConfirmDialog>
  );
}
