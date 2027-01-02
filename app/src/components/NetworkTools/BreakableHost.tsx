import { Fragment } from "react";

/**
 * The longest label kept on one line. Host labels are short ("ae-12",
 * "core1", "example"); a longer run is a token such as a DKIM key, which may
 * still break anywhere so it never widens the table (#9811).
 */
const LONGEST_KEPT_LABEL = 24;

/** One run of a host or address between break opportunities. */
export interface HostBreakPart {
  text: string;
  /** Kept on one line, so it never breaks inside (e.g. at "ae-12"'s hyphen). */
  keep: boolean;
  /** Ends in "." or ":", so a line may break after it. */
  breakAfter: boolean;
}

/**
 * Split a host name or address into its labels (#10078): a part ends after
 * each "." and ":" (IPv6, host:port), and whitespace is a part of its own.
 * The parts join back to exactly `text`.
 */
export function hostBreakParts(text: string): HostBreakPart[] {
  const runs = text.match(/\s+|[^\s.:]*[.:]|[^\s.:]+/g) ?? [];
  return runs.map((run) => {
    const space = /^\s/.test(run);
    return {
      text: run,
      keep: !space && run.length <= LONGEST_KEPT_LABEL,
      breakAfter: /[.:]$/.test(run),
    };
  });
}

/**
 * A host name or address that wraps only at label boundaries (#10078): a line
 * breaks after a "." or ":", never mid-label ("ae-" / "…example.ne" / "t").
 * `<wbr>` and the label spans add no text, so copy gives the plain value.
 */
export function BreakableHost({ text }: { text: string }) {
  return (
    <span className="network-panel__host">
      {hostBreakParts(text).map((part, i) => (
        <Fragment key={i}>
          {part.keep ? <span className="network-panel__host-label">{part.text}</span> : part.text}
          {part.breakAfter && <wbr />}
        </Fragment>
      ))}
    </span>
  );
}
