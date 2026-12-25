import type { ReactNode } from "react";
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
}

/**
 * A session or host name in the status bar (#6390). When it does not fit it is
 * cut in its middle, the way tab titles are, so the end (the domain, the port)
 * stays visible; in the item's short form it is cut shorter rather than
 * hidden. The full name belongs in the item's tooltip.
 */
export function StatusBarName({ text, className, host }: StatusBarNameProps) {
  // The tail starts right at the drawn "…", no stray space (#6405, #6415).
  const closeGap = useCloseEllipsisGap(text);
  const hostParts = host ? splitHostForTruncation(text) : null;
  const { head, tail } = hostParts ?? splitForMiddleTruncation(text, NAME_TAIL_CHARS);
  const classes = [
    "status-bar__label",
    "status-bar__label--shrink",
    hostParts ? "status-bar__label--host" : "",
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
  /**
   * The item's meaning icon. A count always draws it (#8756): its short form
   * is the icon and the number, so the number never stands alone.
   */
  icon: ReactNode;
  /** E.g. "2 services running · 1 error": the leading number stays in the short form. */
  text: string;
}

/**
 * A count's icon and text (#6390, #8756): the icon and the leading number
 * always show; the words after the number are the label that the item's short
 * form hides, so a shrunk count reads "icon 2", never a bare icon and never a
 * bare number.
 */
export function StatusBarCount({ icon, text }: StatusBarCountProps) {
  const match = /^(\S+)\s+(.+)$/.exec(text);
  if (!match)
    return (
      <>
        {icon}
        <span className="status-bar__label">{text}</span>
      </>
    );
  return (
    <>
      {icon}
      <span className="status-bar__count">{match[1]}</span>{" "}
      <span className="status-bar__label">{match[2]}</span>
    </>
  );
}
