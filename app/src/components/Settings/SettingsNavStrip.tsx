import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, MoreHorizontal, type LucideIcon } from "lucide-react";
import {
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItemIndicator,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
} from "@/components/ui/Menu";
import { Tooltip, TooltipProvider } from "@/components/ui/Tooltip";
import { StatusDot } from "@/components/ui/StatusDot";
import type { Attention } from "@/utils/attention";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useStripLayout } from "./useStripFit";

/** One category of a {@link SettingsNavStrip}. */
export interface CategoryItem {
  id: string;
  label: string;
}

/** A labelled run of categories: the wide nav's group (#9838). */
export interface CategoryGroup {
  id: string;
  label: string;
  categories: readonly string[];
}

/** One headed section of the More menu: a group's overflowed categories. */
interface MenuSection {
  group: CategoryGroup | undefined;
  items: CategoryItem[];
}

/** Props for {@link SettingsNavStrip}. */
export interface SettingsNavStripProps {
  categories: CategoryItem[];
  iconMap: Record<string, LucideIcon>;
  activeCategory: string;
  onCategoryChange: (category: string) => void;
  highlightedCategories?: Set<string>;
  /**
   * Renders one category tab; `overflowed` tabs stay in the DOM, hidden, and a
   * `labelled` one shows its label beside its icon.
   */
  renderItem: (cat: CategoryItem, overflowed: boolean, labelled: boolean) => ReactNode;
  /** The tabs' arrow-key handler, which the More button shares for Left/Right. */
  onArrowKey: (e: React.KeyboardEvent) => void;
  /** Categories that wait for a step (#7141): More and its menu rows show their dot. */
  attention?: Partial<Record<string, Attention>>;
  /** The tab list's accessible name. */
  ariaLabel: string;
  /**
   * The wide nav's groups (#9838): the strip then overflows whole groups and
   * the More menu heads its rows with them. Without, it splits item by item.
   */
  groups?: readonly CategoryGroup[];
}

/**
 * The index after each run of `categories` that share a group, in order: where
 * the strip may end without splitting a group. Empty without groups.
 */
export function groupEnds(
  categories: readonly CategoryItem[],
  groups: readonly CategoryGroup[] | undefined
): number[] {
  if (!groups || groups.length === 0) return [];
  const groupOf = (id: string) => groups.find((g) => g.categories.includes(id));
  const ends: number[] = [];
  categories.forEach((cat, i) => {
    const next = categories[i + 1];
    if (!next || groupOf(next.id) !== groupOf(cat.id)) ends.push(i + 1);
  });
  return ends;
}

/** Split the menu's categories into runs of one group each, in order. */
function menuSections(
  items: readonly CategoryItem[],
  groups: readonly CategoryGroup[] | undefined
): MenuSection[] {
  const sections: MenuSection[] = [];
  for (const cat of items) {
    const group = groups?.find((g) => g.categories.includes(cat.id));
    const last = sections[sections.length - 1];
    if (last && last.group === group) last.items.push(cat);
    else sections.push({ group, items: [cat] });
  }
  return sections;
}

/**
 * The compact, icon-only category strip of a narrow Settings panel or
 * connection editor (#6389). It shows as many whole icons as fit and puts the
 * rest into a trailing "More" (⋯) menu that lists them with icon and label.
 * The strip never scrolls and never shows an icon cut in half.
 *
 * The open category always shows in the strip (#6399): picked from More, it
 * takes the strip's last slot and keeps its row in the menu, ticked. Where
 * there is room the open tab also shows its name. Only with no room for a
 * single icon does More stand in for it, shown as selected.
 *
 * The overflowed tabs stay in the tab list, hidden, so the list still names
 * every category (test harnesses enumerate it). Keyboard: Tab reaches the
 * active tab (or More when the active category has no room); Left/Right on
 * either move through every category; Enter, Space or Down on More opens it.
 */
export function SettingsNavStrip({
  categories,
  iconMap,
  activeCategory,
  onCategoryChange,
  highlightedCategories,
  renderItem,
  onArrowKey,
  attention,
  ariaLabel,
  groups,
}: SettingsNavStripProps) {
  const stripRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const activeIndex = categories.findIndex((c) => c.id === activeCategory);
  // During a search the matches stand out, not the page shown before it (#5860).
  const label = highlightedCategories ? undefined : categories[activeIndex]?.label;
  const ends = groupEnds(categories, groups);
  const layout = useStripLayout(stripRef, labelRef, categories.length, activeIndex, label, ends);
  const overflow = layout.menu.map((i) => categories[i]);
  const sections = menuSections(overflow, groups);
  const headingIdBase = useId();
  const activeInMore = activeIndex >= 0 && !layout.shown[activeIndex];
  const activeLabel = activeInMore ? categories[activeIndex].label : undefined;
  // During a search, More stands out when the menu holds a match.
  const moreDimmed =
    highlightedCategories !== undefined && !overflow.some((c) => highlightedCategories.has(c.id));
  // A marked category inside More marks More too (#7141): red when one is red.
  const moreMarks = overflow.flatMap((c) => {
    const mark = attention?.[c.id];
    return mark ? [mark] : [];
  });
  const moreTone = moreMarks.some((m) => m.tone === "error") ? "error" : moreMarks[0]?.tone;
  const moreName = activeLabel ? `More categories (${activeLabel} open)` : "More categories";
  const moreLabel =
    moreMarks.length > 0 ? `${moreName}, ${moreMarks.map((m) => m.label).join(", ")}` : moreName;

  const lastInput = useLastInput();
  const noteKey = useFocusFollowsActive(stripRef, moreRef, activeCategory, activeInMore);

  return (
    <TooltipProvider>
      <div
        className="settings-nav-strip"
        ref={stripRef}
        data-testid="settings-category-strip"
        onKeyDownCapture={noteKey}
      >
        <div
          className="settings-nav settings-nav--compact"
          role="tablist"
          aria-label={ariaLabel}
          data-testid="settings-category-nav"
        >
          {categories.map((cat, index) =>
            renderItem(cat, !layout.shown[index], layout.labelled && index === activeIndex)
          )}
        </div>
        {/* Measures the open category's label, to know whether it fits. */}
        <span className="settings-nav__label-measure" ref={labelRef} aria-hidden="true">
          {label}
        </span>
        {overflow.length > 0 && (
          <DropdownMenuRoot onOpenChange={setMenuOpen}>
            {/* Closed while the menu is open: it would cover the menu's top rows. */}
            <Tooltip content={moreLabel} side="bottom" open={menuOpen ? false : undefined}>
              <DropdownMenuTrigger asChild>
                <button
                  ref={moreRef}
                  type="button"
                  className={[
                    "settings-nav__item",
                    "settings-nav__more",
                    activeInMore && !highlightedCategories ? "settings-nav__item--active" : "",
                    moreDimmed ? "settings-nav__item--dimmed" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  aria-label={moreLabel}
                  data-active={activeInMore ? "true" : undefined}
                  data-testid="settings-more-categories"
                  onKeyDown={(e) => {
                    if (e.key === "ArrowLeft" || e.key === "ArrowRight") onArrowKey(e);
                  }}
                >
                  <MoreHorizontal size={ICON_SIZE.md} aria-hidden="true" />
                  {moreTone && (
                    <StatusDot
                      tone={moreTone}
                      size="sm"
                      className="settings-nav__dot"
                      testId="settings-more-categories-dot"
                      ariaHidden
                    />
                  )}
                </button>
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent
              align="end"
              sideOffset={4}
              onCloseAutoFocus={(e) => {
                // After a mouse pick, put the focus back without the keyboard
                // focus ring (#6399); a keyboard close keeps the ring.
                if (lastInput.current !== "pointer") return;
                e.preventDefault();
                const strip = stripRef.current;
                const target =
                  strip?.querySelector<HTMLElement>(
                    '[role="tab"][aria-selected="true"]:not([hidden])'
                  ) ?? moreRef.current;
                if (target) quietFocus(target);
              }}
            >
              {sections.map((section, index) => {
                // One labelled radio group per wide-nav group (#9838): the
                // heading is the shared Menu label, which arrow keys skip.
                const headingId = section.group
                  ? `${headingIdBase}-${section.group.id}`
                  : undefined;
                return (
                  <Fragment key={section.group?.id ?? `ungrouped-${index}`}>
                    {index > 0 && <MenuSeparator />}
                    {section.group && (
                      <MenuLabel
                        id={headingId}
                        data-testid={`settings-more-group-${section.group.id}`}
                      >
                        {section.group.label}
                      </MenuLabel>
                    )}
                    <MenuRadioGroup
                      value={activeCategory}
                      onValueChange={onCategoryChange}
                      aria-labelledby={headingId}
                    >
                      {section.items.map((cat) => {
                        const Icon = iconMap[cat.id];
                        const mark = attention?.[cat.id];
                        const dimmed =
                          highlightedCategories !== undefined && !highlightedCategories.has(cat.id);
                        return (
                          <MenuRadioItem
                            key={cat.id}
                            value={cat.id}
                            icon={<Icon size={ICON_SIZE.sm} aria-hidden="true" />}
                            className={
                              [
                                cat.id === activeCategory && !highlightedCategories
                                  ? "settings-nav__more-item--active"
                                  : "",
                                dimmed ? "settings-nav__more-item--dimmed" : "",
                              ]
                                .filter(Boolean)
                                .join(" ") || undefined
                            }
                            data-testid={`settings-more-category-${cat.id}`}
                          >
                            {cat.label}
                            {mark && (
                              <StatusDot
                                tone={mark.tone}
                                size="sm"
                                className="settings-nav__more-dot"
                                testId={`settings-more-category-${cat.id}-dot`}
                                label={mark.label}
                              />
                            )}
                            <MenuItemIndicator className="settings-nav__more-check">
                              <Check size={ICON_SIZE.sm} aria-hidden="true" />
                            </MenuItemIndicator>
                          </MenuRadioItem>
                        );
                      })}
                    </MenuRadioGroup>
                  </Fragment>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenuRoot>
        )}
      </div>
    </TooltipProvider>
  );
}

/**
 * Keep the keyboard focus on the active category's control while it is in the
 * strip (roving focus): an arrow key moves it onto the newly active tab, also
 * when that tab was just promoted out of More and the one that held the focus
 * went into it (#6399), or onto More when the active category has no room.
 * Does nothing unless the focus is in the strip or an arrow key was pressed
 * there, so a click or a link that changes the category never steals it.
 *
 * Returns the strip's capture-phase key handler, which notes the arrow key.
 */
function useFocusFollowsActive(
  stripRef: React.RefObject<HTMLDivElement | null>,
  moreRef: React.RefObject<HTMLButtonElement | null>,
  activeCategory: string,
  activeInMore: boolean
): (e: React.KeyboardEvent) => void {
  const arrowed = useRef(false);
  useEffect(() => {
    const strip = stripRef.current;
    const focused = document.activeElement;
    const keyed = arrowed.current;
    arrowed.current = false;
    if (!strip) return;
    if (!keyed && !(focused instanceof HTMLElement && strip.contains(focused))) return;
    const target = activeInMore
      ? moreRef.current
      : strip.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (target && target !== focused) target.focus();
  }, [stripRef, moreRef, activeCategory, activeInMore]);
  return useCallback(
    (e: React.KeyboardEvent) => {
      // Menu rows are portaled but bubble here through React; only the strip's own.
      const inStrip = e.target instanceof Node && stripRef.current?.contains(e.target);
      // Left/Right move the category from a tab or More; Up/Down only from a
      // tab (on More, Down opens the menu).
      const sideways = e.key === "ArrowLeft" || e.key === "ArrowRight";
      const onTab = e.target instanceof HTMLElement && e.target.getAttribute("role") === "tab";
      arrowed.current = Boolean(inStrip) && (sideways || (onTab && e.key.startsWith("Arrow")));
    },
    [stripRef]
  );
}

/**
 * Whether the user last pressed a key or a pointer: Radix gives the menu's
 * close no way to tell a mouse pick from Enter on an item.
 */
function useLastInput(): React.RefObject<"pointer" | "keyboard"> {
  const last = useRef<"pointer" | "keyboard">("keyboard");
  useEffect(() => {
    const onPointer = () => {
      last.current = "pointer";
    };
    const onKey = () => {
      last.current = "keyboard";
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, []);
  return last;
}

/**
 * Focus `el` without its keyboard focus ring: a script focus after a click
 * still matches `:focus-visible` in Chromium and WebKit. The ring comes back
 * with the next key pressed on it; leaving it ends the quiet state.
 */
function quietFocus(el: HTMLElement): void {
  el.dataset.quietFocus = "true";
  const end = () => {
    delete el.dataset.quietFocus;
    el.removeEventListener("keydown", end);
    el.removeEventListener("blur", end);
  };
  el.addEventListener("keydown", end);
  el.addEventListener("blur", end);
  el.focus();
}
