import { CutName } from "@/components/ui/TruncatedText";

/** Props of {@link PaletteTarget}. */
interface PaletteTargetProps {
  /** The line, cut in its middle when it does not fit. */
  text: string;
}

/**
 * An automation row's target line (#6439): it ends with the name it acts on,
 * so it is cut in its middle and named in full on hover.
 */
export function PaletteTarget({ text }: PaletteTargetProps): React.ReactElement {
  return (
    <span className="command-palette__target">
      <CutName text={text} tooltip />
    </span>
  );
}
