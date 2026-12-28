import { useState } from "react";
import { collectLiveTabs, useAppStore } from "@/store/appStore";
import { MoreBelow } from "@/components/ui";
import { useRowsBelow } from "@/hooks/useRowsBelow";
import type { ComboboxListNav } from "@/hooks/useComboboxListNav";
import { useTabActivityOf } from "@/components/Terminal/useTabActivity";
import { useOpenTabStatus } from "./useOpenTabStatus";
import { PaletteOption, type PaletteActivate, type RowMenuSpec } from "./PaletteOption";
import type { PaletteTrailContext } from "./PaletteOptionTrail";
import { LIST_ID, type PaletteEntry, type PaletteMode, type PaletteSection } from "./paletteEntry";

/** Props of {@link PaletteList}. */
interface PaletteListProps {
  /** The list's parts; one with a null label is listed without a heading. */
  sections: readonly PaletteSection[];
  nav: ComboboxListNav<PaletteEntry>;
  mode: PaletteMode;
  /** Where an automation would type, or null without a terminal tab. */
  runTarget: string | null;
  activate: PaletteActivate;
  /** A row's menu, where it has one: the "Recent" rows (#9780). */
  menuOf?: (entry: PaletteEntry) => RowMenuSpec | undefined;
}

/**
 * The palette's results listbox: its parts under their headings (#6478), each
 * a group of rows; option indices run on across the parts. Under it, the
 * shared "12 more below" while rows end below its edge (#9474): an overlay
 * scrollbar shows nothing at rest, so a cut list looked like the whole list.
 */
export function PaletteList({
  sections,
  nav,
  mode,
  runTarget,
  activate,
  menuOf,
}: PaletteListProps): React.ReactElement {
  const connectionTypes = useAppStore((s) => s.connectionTypes);
  // "asks where" needs something to choose from.
  const anyTerminal = useAppStore((s) =>
    collectLiveTabs(s).some((tab) => tab.contentType === "terminal")
  );
  const [list, setList] = useState<HTMLUListElement | null>(null);
  // Options only: a section's heading is not a row (#9474).
  const rowsBelow = useRowsBelow(list, '[role="option"]', sections);
  const tabStatusOf = useOpenTabStatus();
  const activityOf = useTabActivityOf();
  const context: PaletteTrailContext = {
    mode,
    runTarget,
    anyTerminal,
    connectionTypes,
    tabStatusOf,
    // A shown tab's output is in view, so only a tab not shown has a mark (#8360).
    tabActivityOf: (tab) => (tab.isActive ? undefined : activityOf(tab.id)),
  };
  const renderOption = (entry: PaletteEntry, index: number) => (
    <PaletteOption
      key={entry.key}
      entry={entry}
      optionProps={nav.getOptionProps(index)}
      active={index === nav.activeIndex}
      context={context}
      activate={activate}
      menu={menuOf?.(entry)}
    />
  );
  return (
    <>
      <ul
        ref={setList}
        {...nav.listboxProps}
        className="command-palette__list"
        aria-label="Commands and connections"
      >
        {sections.map((section, sectionIndex) => {
          const offset = sections
            .slice(0, sectionIndex)
            .reduce((sum, previous) => sum + previous.entries.length, 0);
          const options = section.entries.map((entry, i) => renderOption(entry, offset + i));
          if (section.label === null) return options;
          const labelId = `${LIST_ID}-section-${section.id}`;
          return (
            <li key={section.id} role="none" className="command-palette__section">
              <div
                id={labelId}
                className="ui-section-label command-palette__section-label"
                data-testid={`command-palette-section-${section.id}`}
              >
                {section.label}
              </div>
              <ul role="group" aria-labelledby={labelId} className="command-palette__group">
                {options}
              </ul>
            </li>
          );
        })}
      </ul>
      <MoreBelow count={rowsBelow} data-testid="command-palette-more-below" />
    </>
  );
}
