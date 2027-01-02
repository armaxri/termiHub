import { displayAddress } from "@/utils/rawPath";
import {
  memo,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import {
  ArrowUp,
  ArrowDown,
  ChevronDown,
  ChevronRight,
  Clock,
  Folder,
  Monitor,
} from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import {
  Button,
  Progress,
  RowMenu,
  Tooltip,
  useModalPortalContainer,
  type ProgressTone,
} from "@/components/ui";
import { ROW_REVEAL_CLASS, rowActionsClassName } from "@/components/ui/rowState";
import { tf } from "@/i18n/catalog";
import {
  formatThroughput,
  isTerminalTransferState,
  type TransferEntry,
  type TransferQueueState,
} from "@/types/transfer";
import { formatBytes, formatElapsed } from "@/utils/formatters";
import { TransferControls } from "./TransferControls";
import { revealDownload, revealDownloadLabel, revealableDownloadPath } from "./revealDownload";
import { hasSeparateDetail, type FileOpFailure } from "@/utils/fileOpError";
import { describeTransferFailure, transferRetryAdvice } from "@/utils/transferFailure";
import { transferDirectionLabel } from "@/utils/transferHost";
import { failureLeftoverText } from "./transferLeftover";
import { transferRowPaths } from "./transferRowPaths";
import { useCloseEllipsisGap } from "@/hooks/useCloseEllipsisGap";
import type { TransferRowMenuRenderer } from "./transferRowMenu";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName, TruncatedText } from "@/components/ui/TruncatedText";
import { rowTooltipPlacement } from "@/components/ui/rowTooltipPlacement";
import { stallLabel, useTransferStallSeconds } from "./transferStall";
/**
 * What a folder row adds to a file row (#9133). A folder copy's row is a
 * {@link TransferEntryRow} too, built from its files; it opens and closes the
 * file rows beneath it, counts its files in the status cell and names the
 * first failure on its reason line.
 */
export interface TransferFolderProps {
  /** The status cell: "38 of 212 files". */
  status: string;
  /** The failure line ("1 file failed. Couldn't …"), or `null` while none failed. */
  reason: string | null;
  /**
   * What the copy's failed files left behind (#9135), summed: the partials
   * Remove discards. `null` when they left nothing.
   */
  leftover: string | null;
  /** Whether the file rows show beneath the folder row. */
  expanded: boolean;
  /** Open or close the file rows. */
  onToggle: () => void;
  /** Id of the element holding the file rows, for `aria-controls`. */
  filesId: string;
}

/** Props for {@link TransferEntryRow}. */
export interface TransferEntryProps {
  /** The transfer to render. */
  entry: TransferEntry;
  /**
   * Render the narrow, two-line **compact variant** for the file-browser sidebar
   * footer (~250–350px) instead of the wide multi-column Transfer Queue row
   * (#2905). The compact variant stacks a head line (direction icon,
   * name, percent/status, controls) over a full-width progress bar, reusing the
   * same data, {@link TransferControls}, {@link Progress}, and status/byte
   * derivations — so both surfaces share one component and one data source
   * rather than a divergent bespoke row. Defaults to `false` (the wide row).
   */
  compact?: boolean;
  /** Pause an active transfer. */
  onPause: (id: string) => void | Promise<void>;
  /** Resume a paused transfer. */
  onResume: (id: string) => void | Promise<void>;
  /** Cancel a queued/active/paused transfer. */
  onCancel: (id: string) => void | Promise<void>;
  /** Retry a failed/cancelled transfer. */
  onRetry: (id: string) => void | Promise<void>;
  /** Remove a terminal row from the queue. */
  onRemove: (id: string) => void;
  /**
   * Every name in the row's list (#8473). A name is cut in its middle among
   * them, as tree and dialog lists cut theirs, so names that share a start keep
   * the part where they differ. Pass a stable array: the row is memoised.
   */
  siblingNames?: readonly string[];
  /**
   * The machine the transfer goes to or comes from (#8806), as the file
   * browser names it (see `transferHostLabels`). The direction arrow names it
   * ("Upload to Build Box"), and the wide row shows it before the folder.
   * `null` or absent when the session's owner is unknown.
   */
  host?: string | null;
  /**
   * Leave the host out of the folder column (#8806): the panel header names
   * it once when every row shares it. The arrow still names it.
   */
  hideHost?: boolean;
  /**
   * Draw the row as a folder copy's row (#9133): `entry` is the folder's
   * aggregate, and the row leads with the disclosure of its files.
   */
  folder?: TransferFolderProps;
  /**
   * `-1` when the row sits in a roving list (#9404): the row is the tab stop
   * and the arrow keys reach its controls, so none of them is a tab stop.
   */
  controlTabIndex?: -1;
  /**
   * The row's menu (#10183): right-click, a "…" among the controls and
   * Shift+F10 open it. Omitted, the row has none. Pass a stable function: the
   * row is memoised.
   */
  menu?: TransferRowMenuRenderer;
}

/** The typed cause of a dropped link (#9130). */
const CONNECTION_LOST = "connection_lost";

/**
 * The status of an attempt that failed and is retried (#9131): "Connection
 * lost, retrying (2 of 3)…", counting the attempt about to run. `null` for a
 * row that is not retrying.
 */
export function retryingLabel(entry: TransferEntry): string | null {
  if (entry.state !== "active" || !entry.error) return null;
  const count =
    entry.attempt && entry.maxAttempts
      ? ` (${Math.min(entry.attempt + 1, entry.maxAttempts)} of ${entry.maxAttempts})`
      : "";
  return entry.errorCode === CONNECTION_LOST
    ? `Connection lost, retrying${count}…`
    : `Retrying${count}…`;
}

/**
 * The status of a row that waits for its session to reconnect (#9131):
 * "Waiting for build.example.com to reconnect". `null` for any other row.
 */
export function waitingForLinkLabel(entry: TransferEntry, host?: string | null): string | null {
  if (entry.state !== "paused" || entry.errorCode !== CONNECTION_LOST) return null;
  return `Waiting for ${host ?? "the server"} to reconnect`;
}

/**
 * Human-readable status text for the row's status cell. `stallSeconds` is how
 * long an active row has moved no data (#9176), `null` while it moves.
 */
function statusLabel(
  entry: TransferEntry,
  host: string | null,
  stallSeconds: number | null = null
): string {
  switch (entry.state) {
    case "queued":
      return "queued";
    case "paused":
      // A relaunch that needs credentials (#3876) says why it is still paused;
      // a dropped session's transfer waits for it to reconnect (#9131).
      return waitingForLinkLabel(entry, host) ?? entry.error ?? "paused";
    case "completed":
      return "done";
    case "cancelled":
      return "cancelled";
    case "failed":
      // "failed (3/3)" read like a part count next to the stopped bar (#7100).
      return entry.attempt && entry.maxAttempts
        ? `failed after ${entry.attempt} ${entry.attempt === 1 ? "try" : "tries"}`
        : "failed";
    case "active":
    default:
      return retryingLabel(entry) ?? (stallSeconds != null ? stallLabel(stallSeconds) : null) ?? "";
  }
}

/** The failed row's typed wording (#9130), or `null` for any other row. */
function rowFailure(entry: TransferEntry, host?: string | null): FileOpFailure | null {
  if (entry.state !== "failed" || !entry.error?.trim()) return null;
  // A local-disk copy's both ends are this computer, and its typed cause
  // names the local side: "on this computer" reads right for it too.
  return describeTransferFailure({ ...entry, error: entry.error.trim() }, { host });
}

/** A sentence ends with its full stop. */
function asSentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/**
 * The visible reason of a failed row (#6522, #9130): the plain cause and the
 * end that failed, worded like a failed file operation ("Couldn't save
 * “a.pdf” on this computer: you don't have permission."), or the engine's
 * words when the cause is unknown (an event that carries no code). `null` for every other row, and for a
 * failed row that carries no error. The {@link transferPermanentFailureHint} is not
 * part of it: it has its own line so cutting a long reason never hides it
 * (#6553).
 */
export function failureReasonText(entry: TransferEntry, host?: string | null): string | null {
  const failure = rowFailure(entry, host);
  if (!failure) return null;
  // An untyped failure has only the engine's words: they are the reason.
  return asSentence(failure.kind === "other" ? failure.detail : failure.title);
}

/**
 * The engine's own words behind a typed reason (#9130), for the reason's
 * tooltip: `null` when the reason is already those words.
 */
export function failureDetailText(entry: TransferEntry): string | null {
  const failure = rowFailure(entry);
  return failure && hasSeparateDetail(failure) ? asSentence(failure.detail) : null;
}

/**
 * The "Retry won't help" hint of a failed row (#6522), or `null` when Retry may
 * help: a failed row whose reason is transient, or that carries no reason. The
 * row's hint line and the panel's "Retry failed" count share it (#8393), so the
 * bulk action never retries a row that says Retry won't help. It reads the
 * one Retry rule the failure toasts read too ({@link transferRetryAdvice}, #9743).
 */
export function transferPermanentFailureHint(entry: TransferEntry): string | null {
  if (entry.state !== "failed") return null;
  const advice = transferRetryAdvice(entry);
  return advice.kind === "fix-first" ? advice.hint : null;
}

/**
 * The names of a list's transfer rows as one stable array (#8473), for each
 * row's `siblingNames`: it changes only when a name does, not with every
 * progress sample, so the memoised rows keep skipping re-renders.
 */
export function useTransferSiblingNames(rows: readonly TransferEntry[]): readonly string[] {
  const key = JSON.stringify(rows.map((r) => r.name));
  return useMemo(() => JSON.parse(key) as string[], [key]);
}

/** Props for {@link FailureReason}. */
interface FailureReasonProps {
  /** Id the row and its Retry button point at with `aria-describedby`. */
  id: string;
  /** The reason sentence (see {@link failureReasonText}). */
  text: string;
  /** The whole text for the tooltip: the reason and, when there is one, its hint. */
  fullText: string;
  /**
   * The tooltip says more than the line even when the line fits: it carries
   * the engine's own words behind a typed reason (#9130).
   */
  hasDetail?: boolean;
  /** `-1` in a roving list: the arrow keys reach it, Tab does not (#9404). */
  controlTabIndex?: -1;
}

/**
 * Why a transfer failed, as secondary text under its name (#6522). Prose, so it
 * wraps to two lines and is then cut at its end (docs/copy-style.md). Only when
 * cut, or when the tooltip carries the engine's words behind a typed reason
 * (#9130), does it take keyboard focus and open the shared {@link Tooltip}
 * with the whole text on hover or focus; otherwise it is plain text and no tab
 * stop. A `ResizeObserver` re-measures it as the row's width changes. The full
 * text stays in the DOM, so a screen reader reads it whole wherever
 * `aria-describedby` points here.
 */
function FailureReason({
  id,
  text,
  fullText,
  hasDetail = false,
  controlTabIndex,
}: FailureReasonProps) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const isCut = useCallback(() => {
    const el = ref.current;
    if (!el) return false;
    return el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
  }, []);
  // The observer's lifetime is owned by the callback ref (see useElementWidth,
  // #4736): StrictMode's simulated remount does not re-run ref callbacks.
  const attach = useCallback(
    (node: HTMLSpanElement | null) => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      ref.current = node;
      if (!node) return;
      setCut(isCut());
      if (typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(() => setCut(isCut()));
      observer.observe(node);
      observerRef.current = observer;
    },
    [isCut]
  );
  // New text in the same box (a clamped reason keeps its height) is re-measured too.
  useLayoutEffect(() => setCut(isCut()), [text, isCut]);
  const handleOpenChange = useCallback(
    (next: boolean) => setOpen(next && (hasDetail || isCut())),
    [hasDetail, isCut]
  );
  const expandable = cut || hasDetail;
  return (
    <Tooltip content={fullText} side="top" open={open} onOpenChange={handleOpenChange}>
      <span
        ref={attach}
        id={id}
        className="transfer-row__reason"
        // Focusable only when the tooltip says more, so a keyboard user can open
        // it (WCAG 1.4.13); in a roving list the arrow keys reach it (#9404).
        tabIndex={expandable ? (controlTabIndex ?? 0) : undefined}
        data-full-text-tooltip=""
        data-testid="transfer-row-reason"
      >
        {text}
      </span>
    </Tooltip>
  );
}

/** Props for {@link FailureDetails}. */
interface FailureDetailsProps {
  /** Id of the reason line. */
  reasonId: string;
  /** Id of the hint line. */
  hintId: string;
  /** The reason sentence (see {@link failureReasonText}). */
  reason: string;
  /** The {@link transferPermanentFailureHint}, or `null` when Retry may help. */
  hint: string | null;
  /** The engine's words behind a typed reason (see {@link failureDetailText}). */
  detail: string | null;
  /** What the failure left behind (see {@link failureLeftoverText}), #9135. */
  leftover?: string | null;
  /** `-1` in a roving list, see {@link TransferEntryProps.controlTabIndex}. */
  controlTabIndex?: -1;
}

/**
 * The failure block of a failed row (#6553): the reason, cut after two lines,
 * then the "Retry won't help" hint on its own line. The hint is short and never
 * cut, so the most actionable part of the row stays visible however long the
 * reason is; the reason's tooltip still carries the whole text.
 */
function FailureDetails({
  reasonId,
  hintId,
  reason,
  hint,
  detail,
  leftover,
  controlTabIndex,
}: FailureDetailsProps) {
  const fullText = [reason, detail, hint, leftover].filter(Boolean).join(" ");
  return (
    <div className="transfer-row__failure" data-testid="transfer-row-failure">
      <FailureReason
        id={reasonId}
        text={reason}
        fullText={fullText}
        hasDetail={!!detail}
        controlTabIndex={controlTabIndex}
      />
      {hint && (
        <span id={hintId} className="transfer-row__hint" data-testid="transfer-row-hint">
          {hint}
        </span>
      )}
      {leftover && (
        <span className="transfer-row__hint" data-testid="transfer-row-leftover">
          {leftover}
        </span>
      )}
    </div>
  );
}

/**
 * Byte-count readout for a row: `"45 MB / 120 MB"` when the total is
 * known, or just the transferred bytes (`"45 MB"`) when the size is
 * indeterminate — so an unknown-total transfer still shows visible progress.
 */
function byteCountLabel(entry: TransferEntry): string {
  const transferred = formatBytes(entry.transferred);
  if (entry.totalBytes == null) return transferred;
  return `${transferred} / ${formatBytes(entry.totalBytes)}`;
}

/**
 * Split a transfer's path into the destination folder for the path column
 * (#5625): `head` is the folder's parent (truncated with an ellipsis when the
 * row is narrow) and `tail` is the folder's own name with its leading separator
 * (never truncated), so a long path reads `/Users/arne/wo…/paste-here` instead
 * of a prefix every row shares. The file name is dropped when the path ends in
 * it — it already has its own column. Works with `/` and `\` separators.
 */
export function splitTransferLocation(path: string, name: string): { head: string; tail: string } {
  let folder = path;
  if (name && path.length > name.length && path.endsWith(name)) {
    const sep = path[path.length - name.length - 1];
    if (sep === "/" || sep === "\\") {
      folder = path.slice(0, path.length - name.length - 1) || sep;
    }
  }
  const cut = Math.max(folder.lastIndexOf("/"), folder.lastIndexOf("\\"));
  if (cut <= 0) return { head: "", tail: folder };
  return { head: folder.slice(0, cut), tail: folder.slice(cut) };
}

/** What a row's folder column shows (#10306): which machine, the folder, the tooltip. */
export interface TransferRowLocation {
  /** `local`: the folder is on this computer (a download's destination). */
  side: "local" | "remote";
  /** The folder, split for the column; `null` when the row has no path. */
  location: { head: string; tail: string } | null;
  /** The row's path as its tooltip names it, without the host. */
  path: string | null;
  /**
   * Both ends of a download, "From host · /srv/a.pdf → To /Users/me/a.pdf",
   * or `null` when the row's folder tooltip is its host and path alone.
   */
  ends: string | null;
}

/** The last segment of a `/` or `\` path. */
function lastSegment(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

/**
 * The folder a row's column shows (#5625, #10306): its destination, in both
 * directions. An upload's destination is its remote `path`, named with its
 * host. A download's is on this computer ({@link transferRowPaths}): the
 * folder it is saved into, in its native form, so a failure to save there can
 * be located without the row menu; its tooltip names both ends. A download
 * whose local destination is not known keeps the server folder it comes from.
 */
export function transferRowLocation(
  entry: TransferEntry,
  folder: boolean,
  host: string | null
): TransferRowLocation {
  const paths = transferRowPaths(entry, folder);
  if (entry.direction === "download" && paths.destination) {
    const to = paths.destination;
    // A file is saved under its own name, which may differ from the remote one.
    const location = splitTransferLocation(to, folder ? entry.name : lastSegment(to));
    const from = [host, paths.source].filter(Boolean).join(" · ");
    return {
      side: "local",
      location,
      path: to,
      ends: from ? `From ${from} → To ${to}` : `To ${to}`,
    };
  }
  // A path that is not valid UTF-8 shows as its lossy text (#7842).
  const path = entry.path ? displayAddress(entry.path) : null;
  return {
    side: "remote",
    location: path ? splitTransferLocation(path, entry.name) : null,
    path,
    ends: null,
  };
}

/**
 * The bar tone of each transfer state (#8079): done green, failed red. A
 * cancelled bar is neutral (#8316): the user stopped it, nothing failed. A
 * paused bar is neutral too (#8474): pausing is the user's choice, which the
 * meaning map draws in a neutral tone. See {@link transferBarTone} for a pause
 * that carries a reason.
 */
export const TRANSFER_BAR_TONE: Record<TransferQueueState, ProgressTone> = {
  queued: "accent",
  active: "accent",
  paused: "neutral",
  completed: "success",
  failed: "critical",
  cancelled: "neutral",
};

/**
 * A row's bar tone (#8474): {@link TRANSFER_BAR_TONE}, except that a pause
 * carrying a reason (a relaunch that waits on credentials, #3876, or a session
 * that waits to reconnect, #9131) and a retried attempt (#9131) are amber: they
 * want a look, they are not the user's own choice. An active row that has moved
 * no data for a while (`stalled`, #9176) is amber for the same reason.
 */
export function transferBarTone(entry: TransferEntry, stalled = false): ProgressTone {
  if (entry.state === "paused" && entry.error) return "warning";
  // An attempt that failed and is retried (#9131), or one whose data stopped
  // arriving (#9176), is amber too.
  if (retryingLabel(entry) || (stalled && entry.state === "active")) return "warning";
  return TRANSFER_BAR_TONE[entry.state];
}

/**
 * The row needs a look (#8474): it failed, or it is paused for a reason the
 * user has to resolve (#3876). Such rows are listed first, as Open connections
 * lists its problems first (#8420).
 */
export function transferNeedsLook(entry: TransferEntry): boolean {
  return entry.state === "failed" || (entry.state === "paused" && !!entry.error);
}

/**
 * The glyph before a row's status text: the clock for a queued row, the failure
 * octagon in the failure tone for a failed one (#8316), the way failed services,
 * runs and agents draw it, so a failure differs by more than its colour. A
 * cancelled row draws the stop square (#8393), the state a stop leaves, in the
 * status's own neutral tone: the user stopped it, nothing failed.
 */
/**
 * A row cell's hover hint in the shared tooltip, beside the row so it never
 * lies on the rows above and below (#9874, never a native `title`). Without
 * content the cell renders bare.
 */
function RowTip({
  content,
  children,
}: {
  content: string | null | undefined;
  children: ReactElement;
}) {
  if (!content) return children;
  return (
    <Tooltip content={content} side="right" placeAt={rowTooltipPlacement} closeOnLeave>
      {children}
    </Tooltip>
  );
}

function StatusGlyph({ state }: { state: TransferQueueState }) {
  if (state === "queued") return <Clock size={ICON_SIZE.xs} />;
  if (state === "failed") {
    return (
      <MEANING_ICONS.failure
        size={ICON_SIZE.xs}
        className={MEANING_TONE_CLASS.failure}
        aria-hidden="true"
        data-testid="transfer-row-failed-glyph"
      />
    );
  }
  if (state === "cancelled") {
    return (
      <MEANING_ICONS.stop
        size={ICON_SIZE.xs}
        aria-hidden="true"
        data-testid="transfer-row-cancelled-glyph"
      />
    );
  }
  return null;
}

/**
 * The lead of a folder row's name (#9133): the button that opens and closes
 * its file rows, with the tree's chevron, then the folder glyph.
 */
function FolderDisclosure({
  name,
  folder,
  controlTabIndex,
}: {
  name: string;
  folder: TransferFolderProps;
  controlTabIndex?: -1;
}) {
  const Chevron = folder.expanded ? ChevronDown : ChevronRight;
  const label = `${folder.expanded ? "Hide" : "Show"} the files of ${name}`;
  return (
    <>
      <Button
        iconOnly
        variant="ghost"
        size="sm"
        className="transfer-row__disclosure"
        aria-label={label}
        aria-expanded={folder.expanded}
        aria-controls={folder.expanded ? folder.filesId : undefined}
        tabIndex={controlTabIndex}
        data-testid="transfer-folder-toggle"
        icon={<Chevron size={ICON_SIZE.sm} aria-hidden="true" />}
        onClick={folder.onToggle}
      />
      <Folder size={ICON_SIZE.sm} className="transfer-row__folder-icon" aria-hidden="true" />
    </>
  );
}

/**
 * A single Transfer Queue row (#1337): direction icon, name, remote path, a
 * per-state coloured progress bar, percent, transferred/total bytes, throughput,
 * an estimated time-remaining, a status label, and the state-appropriate
 * {@link TransferControls}.
 *
 * The progress bar is the shared {@link Progress} primitive; its per-state
 * colour is the bar's tone (#8079, {@link TRANSFER_BAR_TONE}).
 * Byte counts and the ETA reuse the shared {@link formatBytes} /
 * {@link formatElapsed} formatters.
 *
 * Memoised (#6587): the backend emits progress up to 10 Hz per active
 * transfer, and the projection client keeps every unchanged entry's identity,
 * so a sample re-renders only the row whose entry changed. That holds only
 * while every other prop is stable too: the parent passes the shared, stable
 * handlers of `useTransferControls` and the store's `removeTransfer`. The
 * per-row handlers below are bound to `entry.id` with `useCallback`, so the
 * memoised {@link TransferControls} also skips a progress-only re-render.
 */
export const TransferEntryRow = memo(function TransferEntryRow({
  entry,
  compact = false,
  onPause,
  onResume,
  onCancel,
  onRetry,
  onRemove,
  siblingNames,
  host = null,
  hideHost = false,
  folder,
  controlTabIndex,
  menu,
}: TransferEntryProps) {
  const isUpload = entry.direction === "upload";
  const dirTitle = isUpload ? "Upload" : "Download";
  const dirLabel = transferDirectionLabel(isUpload, host);
  const shownHost = host && !hideHost ? host : null;
  const stallSeconds = useTransferStallSeconds(entry);
  const stalled = stallSeconds != null;
  const status = folder ? folder.status : statusLabel(entry, host, stallSeconds);
  // A stalled row's status is amber, like its bar (#9176).
  const statusClass = `transfer-row__status transfer-row__status--${entry.state}${
    stalled ? " transfer-row__status--stalled" : ""
  }`;
  // The status is cut at the cell's cap and names itself in full in the shared
  // tooltip when cut (#9192). Only a retried attempt keeps the engine's words
  // behind its typed label on the native title (#9131), and then that is its
  // one tooltip; a failed row's reason has its own line (#6522).
  const statusDetail = entry.state === "active" ? (entry.error ?? undefined) : undefined;
  const statusText = (
    <TruncatedText className="transfer-row__status-text" noTooltip={statusDetail !== undefined}>
      {status}
    </TruncatedText>
  );
  const indeterminate = entry.percent == null && entry.state === "active";
  const state: TransferQueueState = entry.state;
  const isFolder = folder !== undefined;
  const {
    side,
    location,
    path: shownPath,
    ends,
  } = useMemo(() => transferRowLocation(entry, isFolder, host), [entry, isFolder, host]);
  // A download's folder is on this computer: no host before it (#10306).
  const rowHost = side === "local" ? null : shownHost;
  const pathTip =
    ends ?? (rowHost && shownPath ? `${rowHost} · ${shownPath}` : (rowHost ?? shownPath));
  // The folder's own name starts right at its parent's drawn "…" (#6405, #10306).
  const closeGap = useCloseEllipsisGap(location ? `${location.head}|${location.tail}` : "");
  const revealPath = revealableDownloadPath(entry);
  const reasonId = useId();
  const hintId = useId();
  // A folder row names its first failed file; that file's own row keeps the
  // engine's words and the "Retry won't help" hint (#9133).
  const reason = folder ? folder.reason : failureReasonText(entry, host);
  const detail = folder ? null : failureDetailText(entry);
  const hint = folder ? null : transferPermanentFailureHint(entry);
  // A finished row has no speed or time left (#8392): it drops those cells, so
  // its name and its one-line status take the room.
  const settled = isTerminalTransferState(state);
  const describedBy = reason ? (hint ? `${reasonId} ${hintId}` : reasonId) : undefined;
  const reasonLine = reason ? (
    <FailureDetails
      reasonId={reasonId}
      hintId={hintId}
      reason={reason}
      hint={hint}
      detail={detail}
      leftover={folder ? folder.leftover : failureLeftoverText(entry)}
      controlTabIndex={controlTabIndex}
    />
  ) : null;

  const id = entry.id;
  const handlePause = useCallback(() => onPause(id), [onPause, id]);
  const handleResume = useCallback(() => onResume(id), [onResume, id]);
  const handleCancel = useCallback(() => onCancel(id), [onCancel, id]);
  const handleRetry = useCallback(() => onRetry(id), [onRetry, id]);
  const handleRemove = useCallback(() => onRemove(id), [onRemove, id]);
  const handleReveal = useCallback(() => {
    if (revealPath) revealDownload(revealPath);
  }, [revealPath]);
  // The row's menu (#10183) portals into an enclosing dialog (Open connections).
  const menuContainer = useModalPortalContainer();
  const errorText = reason ? [reason, detail].filter(Boolean).join(" ") : null;
  /** The row inside the shared row menu: right-click, "…" and Shift+F10 (#10183). */
  const withMenu = (row: (more?: ReactElement) => ReactElement) => {
    if (!menu) return row();
    const items = menu({
      entry,
      folder: folder !== undefined,
      errorText,
      retryUnavailableReason: hint,
      downloadPath: revealPath,
      onPause: handlePause,
      onResume: handleResume,
      onRetry: handleRetry,
      onCancel: handleCancel,
      onRemove: handleRemove,
    });
    return (
      <RowMenu
        items={items}
        label={tf("rowMenu.more", { name: entry.name })}
        buttonClassName={rowActionsClassName()}
        buttonPointerOnly
        container={menuContainer}
        buttonTestId="transfer-row-more"
        contextTestId="transfer-row-menu"
        dropdownTestId="transfer-row-menu-dropdown"
      >
        {row}
      </RowMenu>
    );
  };

  const controls = (more?: ReactElement) => (
    <TransferControls
      state={state}
      onPause={handlePause}
      onResume={handleResume}
      onCancel={handleCancel}
      onRetry={handleRetry}
      onRemove={handleRemove}
      onReveal={revealPath ? handleReveal : undefined}
      revealLabel={revealDownloadLabel()}
      retryDescribedBy={describedBy}
      retryUnavailableReason={hint}
      inPlace={entry.inPlace === true}
      name={entry.name}
      folder={folder !== undefined}
      controlTabIndex={controlTabIndex}
      more={more}
    />
  );

  if (compact) {
    // Compact head readout: percent while it is known, else the transferred-byte
    // count for an indeterminate active transfer (so it still shows movement) —
    // matching the byte-based feedback in the wide row (#3149).
    const meta =
      entry.percent != null ? `${entry.percent}%` : indeterminate ? byteCountLabel(entry) : "";
    return withMenu((more) => (
      <div
        className={`transfer-row transfer-row--compact${folder ? " transfer-row--folder" : ""} ${ROW_REVEAL_CLASS}`}
        data-testid="transfer-row"
        aria-describedby={describedBy}
      >
        <div className="transfer-row__compact-head">
          {/* The compact row has no folder column: its arrow names both ends (#10306). */}
          <RowTip content={ends ?? dirLabel}>
            <span className="transfer-row__dir" aria-label={dirLabel}>
              {isUpload ? <ArrowUp size={ICON_SIZE.xs} /> : <ArrowDown size={ICON_SIZE.xs} />}
            </span>
          </RowTip>
          <span className="transfer-row__name" data-testid="transfer-row-name">
            {folder && (
              <FolderDisclosure
                name={entry.name}
                folder={folder}
                controlTabIndex={controlTabIndex}
              />
            )}
            <CutName text={entry.name} siblings={siblingNames} tooltip />
          </span>
          {meta && (
            <span className="transfer-row__pct" data-testid="transfer-row-bytes">
              {meta}
            </span>
          )}
          {status && (
            <RowTip content={statusDetail}>
              <span className={statusClass} data-testid="transfer-row-status">
                <StatusGlyph state={state} />
                {statusText}
              </span>
            </RowTip>
          )}
          {controls(more)}
        </div>
        {reasonLine}
        <Progress
          className="transfer-row__bar"
          tone={transferBarTone(entry, stalled)}
          value={entry.percent ?? 0}
          max={100}
          indeterminate={indeterminate}
          label={`${entry.name} — ${entry.percent != null ? `${entry.percent}%` : dirTitle}`}
        />
      </div>
    ));
  }

  const rowClass = `transfer-row ${ROW_REVEAL_CLASS}${settled ? " transfer-row--settled" : ""}${
    folder ? " transfer-row--folder" : ""
  }`;

  const cells = (more?: ReactElement) => (
    <>
      <RowTip content={dirLabel}>
        <span className="transfer-row__dir" aria-label={dirLabel}>
          {isUpload ? <ArrowUp size={ICON_SIZE.sm} /> : <ArrowDown size={ICON_SIZE.sm} />}
        </span>
      </RowTip>

      <span className="transfer-row__name" data-testid="transfer-row-name">
        {folder && (
          <FolderDisclosure name={entry.name} folder={folder} controlTabIndex={controlTabIndex} />
        )}
        <CutName text={entry.name} siblings={siblingNames} tooltip />
      </span>

      {(location || rowHost) && (
        <RowTip content={pathTip}>
          <span className="transfer-row__path" data-testid="transfer-row-path">
            {side === "local" && (
              <Monitor
                size={ICON_SIZE.xs}
                className="transfer-row__local"
                aria-hidden="true"
                data-testid="transfer-row-local"
              />
            )}
            {rowHost && (
              <span className="transfer-row__host" data-testid="transfer-row-host">
                {rowHost}
              </span>
            )}
            {rowHost && location && <span className="transfer-row__host-sep"> · </span>}
            {location?.head && <span className="transfer-row__path-head">{location.head}</span>}
            {location && (
              <span className="transfer-row__path-tail" ref={location.head ? closeGap : undefined}>
                {location.tail}
              </span>
            )}
          </span>
        </RowTip>
      )}

      <Progress
        className="transfer-row__bar"
        tone={transferBarTone(entry, stalled)}
        value={entry.percent ?? 0}
        max={100}
        indeterminate={indeterminate}
        label={`${entry.name} — ${entry.percent != null ? `${entry.percent}%` : dirTitle}`}
      />

      <span className="transfer-row__pct">{entry.percent != null ? `${entry.percent}%` : ""}</span>

      {/* A cut count names itself whole in the shared tooltip (#9874). */}
      <TruncatedText className="transfer-row__bytes" data-testid="transfer-row-bytes">
        {byteCountLabel(entry)}
      </TruncatedText>

      {!settled && (
        <span className="transfer-row__speed">{formatThroughput(entry.speedBytesPerSec)}</span>
      )}

      {!settled && (
        <span className="transfer-row__eta" data-testid="transfer-row-eta">
          {entry.etaSeconds != null ? `~${formatElapsed(entry.etaSeconds)} left` : ""}
        </span>
      )}

      <RowTip content={statusDetail}>
        <span className={statusClass} data-testid="transfer-row-status">
          <StatusGlyph state={state} />
          {status && statusText}
        </span>
      </RowTip>

      {controls(more)}
    </>
  );

  if (reason) {
    // A failed row with a reason (#6522): the usual cells on the grid's first
    // line, the reason on a second one, starting below the name (#8473).
    return withMenu((more) => (
      <div
        className={`${rowClass} transfer-row--with-reason`}
        data-testid="transfer-row"
        aria-describedby={describedBy}
      >
        {cells(more)}
        {reasonLine}
      </div>
    ));
  }

  return withMenu((more) => (
    <div className={rowClass} data-testid="transfer-row">
      {cells(more)}
    </div>
  ));
});
