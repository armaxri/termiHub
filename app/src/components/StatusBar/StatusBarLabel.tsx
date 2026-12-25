import { useCloseEllipsisGap } from "@/hooks/useCloseEllipsisGap";
import { splitForMiddleTruncation } from "@/utils/middleTruncation";
import { splitHostForTruncation } from "@/utils/hostTruncation";

/** How many characters at a name's end stay visible: enough for `example.com`. */
const NAME_TAIL_CHARS = 12;

/** Props for {@link StatusBarName}. */
export interface StatusBarNameProps {
  text: string;
  /** Extra classes, e.g. the item's own max width. */
  className?: string;
  /**
   * The text names a host (`SSH: user@host:port`, `host`): it is cut at a
   * label boundary, keeping the whole domain (#6415), and its short form is
   * the "…" and that domain end, never a fragment of the head.
   */
  host?: boolean;
  /**
   * In the item's short form the name goes entirely (kept for screen readers),
   * because a chip beside it already names the same host (#6415).
   */
  hideCompact?: boolean;
}

/**
 * A session or host name in the status bar (#6390). When it does not fit it is
 * cut in its middle, the way tab titles are, so the end (the domain, the port)
 * stays visible; in the item's short form it is cut shorter rather than
 * hidden. The full name belongs in the item's tooltip.
 */
export function StatusBarName({ text, className, host, hideCompact }: StatusBarNameProps) {
  // The tail starts right at the drawn "…", no stray space (#6405, #6415).
  const closeGap = useCloseEllipsisGap(text);
  const hostParts = host ? splitHostForTruncation(text) : null;
  const { head, tail } = hostParts ?? splitForMiddleTruncation(text, NAME_TAIL_CHARS);
  const classes = [
    "status-bar__label",
    hideCompact ? "" : "status-bar__label--shrink",
    hostParts && !hideCompact ? "status-bar__label--host" : "",
    "ui-truncate",
    tail ? "ui-truncate--middle" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  if (!tail) return <span className={classes}>{text}</span>;
  return (
    <span className={classes}>
      <span className="ui-truncate__head">{head}</span>
      <span className="ui-truncate__tail" ref={closeGap}>
        {tail}
      </span>
    </span>
  );
}

/** Props for {@link StatusBarCount}. */
export interface StatusBarCountProps {
  /** E.g. "2 running · 1 error": the leading number stays in the short form. */
  text: string;
}

/**
 * A count's text (#6390): its leading number always shows; the words after it
 * are the label that the item's short form hides, so a shrunk count reads
 * "icon 2", not a bare icon.
 */
export function StatusBarCount({ text }: StatusBarCountProps) {
  const match = /^(\S+)\s+(.+)$/.exec(text);
  if (!match) return <span className="status-bar__label">{text}</span>;
  return (
    <>
      <span className="status-bar__count">{match[1]}</span>{" "}
      <span className="status-bar__label">{match[2]}</span>
    </>
  );
}
