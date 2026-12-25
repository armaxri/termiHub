import type { ComboboxOptionProps } from "@/hooks/useComboboxListNav";
import { CutName, TruncatedText } from "@/components/ui/TruncatedText";
import { disabledReason, isDisabled, opensAnotherSession, type PaletteEntry } from "./paletteEntry";
import { PaletteOptionIcon } from "./PaletteOptionIcon";
import { PaletteOptionTrail, type PaletteTrailContext } from "./PaletteOptionTrail";

/** How an entry is activated: Enter, or Alt+Enter for another session (#7930). */
export type PaletteActivate = (
  entry: PaletteEntry | undefined,
  options?: { newSession?: boolean }
) => void;

/** Props of {@link PaletteOption}. */
interface PaletteOptionProps {
  entry: PaletteEntry;
  /** Its option props from the combobox navigation. */
  optionProps: ComboboxOptionProps;
  /** It is the highlighted entry. */
  active: boolean;
  context: PaletteTrailContext;
  activate: PaletteActivate;
}

/** One row of the palette's list: glyph, name, why it is inert or what it does, and its end. */
export function PaletteOption({
  entry,
  optionProps: comboboxProps,
  active,
  context,
  activate,
}: PaletteOptionProps): React.ReactElement {
  const disabled = isDisabled(entry);
  // The option's role and state are spelled out so the a11y lint sees them.
  const { role: _role, "aria-selected": selected, onClick: select, ...optionProps } = comboboxProps;
  // An automation says it on its target line; the others on a line of their own.
  const reason = disabled && entry.kind !== "automation" ? disabledReason(entry) : undefined;
  // An available command that its name alone does not explain says what it does (#8562).
  const note = reason ?? (!disabled && entry.kind === "command" ? entry.description : undefined);
  const reasonId = note ? `${optionProps.id}-reason` : undefined;
  // A connection that is open says what Alt+Enter does (#7930).
  const anotherSession = context.mode === "root" && opensAnotherSession(entry);
  const anotherId = anotherSession ? `${optionProps.id}-another` : undefined;
  // Alt+click is Alt+Enter's twin (#7930); the keys live on the input.
  const pointer = {
    onClick: (event: React.MouseEvent) => {
      if (anotherSession && event.altKey) activate(entry, { newSession: true });
      else select();
    },
  };
  return (
    <li
      role="option"
      aria-selected={selected}
      {...optionProps}
      {...pointer}
      aria-disabled={disabled || undefined}
      aria-describedby={reasonId ?? anotherId}
      className={`command-palette__item${active ? " command-palette__item--active" : ""}${
        disabled ? " command-palette__item--disabled" : ""
      }`}
      data-testid={`command-palette-item-${entry.key}`}
    >
      <span className="command-palette__icon" aria-hidden="true">
        <PaletteOptionIcon entry={entry} />
      </span>
      <span className="command-palette__label">
        {entry.kind === "broadcast-pick" ? (
          <span className="command-palette__verb">Run </span>
        ) : null}
        <CutName text={entry.label} tooltip />
      </span>
      {note ? (
        <span
          id={reasonId}
          className="command-palette__reason"
          data-testid={`command-palette-reason-${entry.key}`}
        >
          {/* Cut at its end, and named in full on hover (#8737). */}
          <TruncatedText>{note}</TruncatedText>
        </span>
      ) : null}
      <PaletteOptionTrail entry={entry} context={context} anotherId={anotherId} />
    </li>
  );
}
