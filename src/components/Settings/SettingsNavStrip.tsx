import { useEffect, useRef, type ReactNode } from "react";
import { Check, MoreHorizontal, type LucideIcon } from "lucide-react";
import {
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
} from "@/components/ui/Menu";
import { Tooltip, TooltipProvider } from "@/components/ui/Tooltip";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useStripFit } from "./useStripFit";

/** One category of a {@link SettingsNavStrip}. */
export interface CategoryItem {
  id: string;
  label: string;
}

/** Props for {@link SettingsNavStrip}. */
export interface SettingsNavStripProps {
  categories: CategoryItem[];
  iconMap: Record<string, LucideIcon>;
  activeCategory: string;
  onCategoryChange: (category: string) => void;
  highlightedCategories?: Set<string>;
  /** Renders one category tab; `overflowed` tabs stay in the DOM, hidden. */
  renderItem: (cat: CategoryItem, overflowed: boolean) => ReactNode;
  /** The tabs' arrow-key handler, which the More button shares for Left/Right. */
  onArrowKey: (e: React.KeyboardEvent) => void;
}

/**
 * The compact, icon-only category strip of a narrow Settings panel or
 * connection editor (#6389). It shows as many whole icons as fit and puts the
 * rest into a trailing "More" (⋯) menu that lists them with icon and label;
 * when the open category is one of them, More shows as selected. The strip
 * never scrolls and never shows an icon cut in half.
 *
 * The overflowed tabs stay in the tab list, hidden, so the list still names
 * every category (test harnesses enumerate it). Keyboard: Tab reaches the
 * active tab (or More when the active category is in the menu); Left/Right on
 * either move through every category, and the focus follows onto More when
 * the next category is in the menu; Enter, Space or Down on More opens it.
 */
export function SettingsNavStrip({
  categories,
  iconMap,
  activeCategory,
  onCategoryChange,
  highlightedCategories,
  renderItem,
  onArrowKey,
}: SettingsNavStripProps) {
  const stripRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const shown = useStripFit(stripRef, categories.length);
  const overflow = categories.slice(shown);
  const activeInMore = overflow.some((c) => c.id === activeCategory);
  const activeLabel = overflow.find((c) => c.id === activeCategory)?.label;
  // During a search, More stands out when the menu holds a match.
  const moreDimmed =
    highlightedCategories !== undefined && !overflow.some((c) => highlightedCategories.has(c.id));
  const moreLabel = activeLabel ? `More categories (${activeLabel} open)` : "More categories";

  useFocusFollowsActive(stripRef, moreRef, activeCategory, activeInMore);

  return (
    <TooltipProvider>
      <div className="settings-nav-strip" ref={stripRef} data-testid="settings-category-strip">
        <div
          className="settings-nav settings-nav--compact"
          role="tablist"
          aria-label="Settings categories"
          data-testid="settings-category-nav"
        >
          {categories.map((cat, index) => renderItem(cat, index >= shown))}
        </div>
        {overflow.length > 0 && (
          <DropdownMenuRoot>
            <Tooltip content={moreLabel} side="bottom">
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
                </button>
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent align="end" sideOffset={4}>
              <MenuRadioGroup value={activeCategory} onValueChange={onCategoryChange}>
                {overflow.map((cat) => {
                  const Icon = iconMap[cat.id];
                  const dimmed =
                    highlightedCategories !== undefined && !highlightedCategories.has(cat.id);
                  return (
                    <MenuRadioItem
                      key={cat.id}
                      value={cat.id}
                      icon={<Icon size={ICON_SIZE.sm} aria-hidden="true" />}
                      className={dimmed ? "settings-nav__more-item--dimmed" : undefined}
                      data-testid={`settings-more-category-${cat.id}`}
                    >
                      {cat.label}
                      <MenuItemIndicator className="settings-nav__more-check">
                        <Check size={ICON_SIZE.sm} aria-hidden="true" />
                      </MenuItemIndicator>
                    </MenuRadioItem>
                  );
                })}
              </MenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenuRoot>
        )}
      </div>
    </TooltipProvider>
  );
}

/**
 * Keep the keyboard focus on the active category's control while it is in the
 * strip: an arrow key that opens a category in the More menu moves the focus
 * onto More, and one that comes back moves it onto the tab (roving focus).
 * Does nothing while the focus is elsewhere, so a click or a link that changes
 * the category never steals it.
 */
function useFocusFollowsActive(
  stripRef: React.RefObject<HTMLDivElement | null>,
  moreRef: React.RefObject<HTMLButtonElement | null>,
  activeCategory: string,
  activeInMore: boolean
): void {
  useEffect(() => {
    const strip = stripRef.current;
    const focused = document.activeElement;
    if (!strip || !(focused instanceof HTMLElement) || !strip.contains(focused)) return;
    const target = activeInMore
      ? moreRef.current
      : strip.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (target && target !== focused) target.focus();
  }, [stripRef, moreRef, activeCategory, activeInMore]);
}
