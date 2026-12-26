import { useState } from "react";
import type { ComboboxOptionProps } from "@/hooks/useComboboxListNav";
import { CutName, TruncatedText } from "@/components/ui/TruncatedText";
import { Tooltip } from "@/components/ui/Tooltip";
import { ExternalMark } from "@/components/ui/ExternalMark";
import { blockedMark } from "@/components/Sidebar/wordMark";
import { isDisabled, opensAnotherSession, type PaletteEntry } from "./paletteEntry";
import { rowBlockedReason } from "./paletteRowText";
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

/**
 * Why a row cannot run (#9091): the shared blocked mark, its amber "no" sign
 * and "Blocked · <why>", as the sidebar rows say it. Every kind of row that
 * cannot run draws it here, in its reason slot, and no other row does.
 */
function PaletteReason({ id, entryKey, reason }: { id: string; entryKey: string; reason: string }) {
  const mark = blockedMark(reason);
  return (
    <span
      id={id}
      className="command-palette__reason"
      data-testid={`command-palette-reason-${entryKey}`}
    >
      <span className="command-palette__reason-mark" aria-hidden="true">
        {mark.children}
      </span>
      {/* Cut at its end, and named in full on hover (#8737). */}
      <TruncatedText>{mark.text}</TruncatedText>
    </span>
  );
}

/**
 * A row's name, and an available command's description on hover (#9091): the
 * description is never drawn on the row, where it read like a reason and cut
 * the name, but in the name's tooltip (the option's accessible description
 * carries it too). The tooltip is mounted on the first hover, as a cut
 * name's is, so a list of rows mounts none.
 */
function PaletteLabel({
  entry,
  description,
}: {
  entry: PaletteEntry;
  description: string | undefined;
}) {
  const [hovered, setHovered] = useState(false);
  const [open, setOpen] = useState(false);
  const name = <CutName text={entry.label} tooltip={!description} />;
  const verb =
    entry.kind === "broadcast-pick" ? <span className="command-palette__verb">Run </span> : null;
  // A command that opens the browser says so as Buttons and menu rows do
  // (#9137): the one shared mark after its name, and "(opens in browser)".
  const external = entry.kind === "command" && entry.opensExternal ? <ExternalMark /> : null;
  if (!description) {
    return (
      <span className="command-palette__label">
        {verb}
        {name}
        {external}
      </span>
    );
  }
  const trigger = (
    <span
      className="command-palette__name"
      data-testid={`command-palette-name-${entry.key}`}
      onPointerEnter={() => {
        setHovered(true);
        setOpen(true);
      }}
    >
      {name}
    </span>
  );
  return (
    <span className="command-palette__label">
      {verb}
      {hovered ? (
        <Tooltip
          content={
            <>
              <span className="command-palette__tooltip-name">{entry.label}</span>
              <br />
              {description}
            </>
          }
          side="top"
          open={open}
          onOpenChange={setOpen}
        >
          {trigger}
        </Tooltip>
      ) : (
        trigger
      )}
      {external}
    </span>
  );
}

/** One row of the palette's list: glyph, name, why it cannot run, and its end. */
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
  // Every row that cannot run says why in one place, with one mark (#9091).
  const reason = rowBlockedReason(entry);
  const reasonId = reason ? `${optionProps.id}-reason` : undefined;
  // An available command that its name alone does not explain says what it
  // does (#8562) on hover and to a screen reader, never on the row (#9091).
  const description = !disabled && entry.kind === "command" ? entry.description : undefined;
  const descriptionId = description ? `${optionProps.id}-description` : undefined;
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
      aria-describedby={reasonId ?? descriptionId ?? anotherId}
      className={`command-palette__item${active ? " command-palette__item--active" : ""}${
        disabled ? " command-palette__item--disabled" : ""
      }`}
      data-testid={`command-palette-item-${entry.key}`}
    >
      <span className="command-palette__icon" aria-hidden="true">
        <PaletteOptionIcon entry={entry} />
      </span>
      <PaletteLabel entry={entry} description={description} />
      {description ? (
        <span id={descriptionId} className="sr-only">
          {description}
        </span>
      ) : null}
      {reason && reasonId ? (
        <PaletteReason id={reasonId} entryKey={entry.key} reason={reason} />
      ) : null}
      <PaletteOptionTrail entry={entry} context={context} anotherId={anotherId} />
    </li>
  );
}
