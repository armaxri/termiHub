import { useCallback } from "react";
import { create } from "zustand";

/**
 * One choice the user made on a section header: open or closed, and the
 * situation it was made in (see {@link useSidebarSection}'s `context`).
 */
interface SectionChoice {
  open: boolean;
  context?: string;
}

/**
 * The one store of the sidebar's collapsible sections (#7904): which sections
 * the user opened or closed, by section id. It lives for the app session
 * (termiHub keeps no UI state in browser storage), so a section keeps its state
 * when its view is switched away and back, instead of each view keeping it in
 * its own `useState` and losing it on remount.
 *
 * A section the user has not touched shows its default.
 */
interface SidebarSectionsState {
  choices: Readonly<Record<string, SectionChoice>>;
  /** Remember that the user opened or closed `id`. */
  setOpen: (id: string, open: boolean, context?: string) => void;
}

export const useSidebarSections = create<SidebarSectionsState>((set) => ({
  choices: {},
  setOpen: (id, open, context) =>
    set((s) => ({ choices: { ...s.choices, [id]: { open, context } } })),
}));

/** Whether `id` is open, from the stored choice or else `defaultOpen`. */
export function sectionOpen(
  choices: Readonly<Record<string, SectionChoice>>,
  id: string,
  defaultOpen: boolean,
  context?: string
): boolean {
  const choice = choices[id];
  return choice && choice.context === context ? choice.open : defaultOpen;
}

/** What {@link useSidebarSection} returns. */
export interface SidebarSection {
  /** Whether the section's content shows. */
  open: boolean;
  /** Open or close the section. */
  setOpen: (open: boolean) => void;
  /** Flip the section. */
  toggle: () => void;
}

/**
 * The open state of one collapsible sidebar section, kept in the one sections
 * store.
 *
 * `context` names the situation a choice belongs to: a choice made in another
 * context does not count, and the default applies again. Remote agents uses it
 * so a collapse made on the empty section does not hide the first agent added
 * (#5010).
 */
export function useSidebarSection(
  id: string,
  defaultOpen = true,
  context?: string
): SidebarSection {
  const open = useSidebarSections((s) => sectionOpen(s.choices, id, defaultOpen, context));
  const store = useSidebarSections((s) => s.setOpen);
  const setOpen = useCallback((next: boolean) => store(id, next, context), [store, id, context]);
  const toggle = useCallback(() => {
    const now = sectionOpen(useSidebarSections.getState().choices, id, defaultOpen, context);
    store(id, !now, context);
  }, [store, id, defaultOpen, context]);
  return { open, setOpen, toggle };
}
