import { PaletteTarget } from "./PaletteTarget";

/** The joint between a row's target and its kind (#8083), as in its own text. */
export const PALETTE_TRAIL_SEPARATOR = " · ";

/** Props of {@link PaletteTrail}. */
interface PaletteTrailProps {
  /** What Enter does or where it goes; cut in its middle when it does not fit. */
  target?: string;
  /** A mark that goes with the kind, just before it (an open tab's status). */
  mark?: React.ReactNode;
  /** The kind of row ("Automation", "Setting", "SSH"). */
  kind?: string;
  /** A key and what it does, at the very end (a command's shortcut). */
  accelerator?: React.ReactNode;
}

/**
 * The one end of every palette row (#8083): its target, then its kind, joined
 * by the same " · " on every kind of row, then a shortcut. Each part is left
 * out when the row has none, and so is the joint.
 */
export function PaletteTrail({
  target,
  mark,
  kind,
  accelerator,
}: PaletteTrailProps): React.ReactElement {
  const hasKind = Boolean(kind) || Boolean(mark);
  return (
    <span className="command-palette__trail">
      {target ? <PaletteTarget text={target} /> : null}
      {target && hasKind ? (
        <span className="command-palette__joint" aria-hidden="true">
          {PALETTE_TRAIL_SEPARATOR}
        </span>
      ) : null}
      {mark}
      {kind ? <span className="command-palette__type">{kind}</span> : null}
      {accelerator}
    </span>
  );
}
