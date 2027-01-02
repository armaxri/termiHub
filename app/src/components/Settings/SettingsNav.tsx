import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, type LucideIcon } from "lucide-react";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { Tooltip, TooltipProvider } from "@/components/ui/Tooltip";
import { StatusDot } from "@/components/ui/StatusDot";
import type { Attention } from "@/utils/attention";
import { SettingsNavStrip, type CategoryItem } from "./SettingsNavStrip";
import "./SettingsNav.css";

/** A labelled heading over some of the categories (#5561). */
export interface SettingsNavGroup<T extends string = string> {
  id: string;
  label: string;
  categories: T[];
  /** Starts folded; opens on click, or by itself while it holds the active or a matched category. */
  collapsible?: boolean;
}

interface SettingsNavProps<T extends string = string> {
  categories: CategoryItem[];
  iconMap: Record<T, LucideIcon>;
  activeCategory: T;
  onCategoryChange: (category: T) => void;
  highlightedCategories?: Set<T>;
  isCompact: boolean;
  /**
   * Optional headings. Without them the nav is one flat tab list, as the
   * connection editor uses it. The compact strip stays one flat tab list, but
   * overflows whole groups and heads its More menu with them (#9838).
   */
  groups?: SettingsNavGroup<T>[];
  /**
   * Id of the content element the tabs control (#6598). Each tab then gets a
   * stable id (see {@link settingsTabId}) and `aria-controls` pointing at it,
   * so the panel can name itself after the active tab.
   */
  panelId?: string;
  /**
   * Categories that wait for a step (#7141), marked with the dot the gear and
   * the status bar use; the tab's accessible name adds the mark's label.
   */
  attention?: Partial<Record<T, Attention>>;
  /**
   * The tab list's accessible name, so a screen reader names the host: the
   * connection editor's pages are not Settings categories.
   */
  ariaLabel?: string;
}

/** The id a {@link SettingsNav} tab carries for `panelId` (#6598). */
export function settingsTabId(panelId: string, categoryId: string): string {
  return `${panelId}-tab-${categoryId}`;
}

export function SettingsNav<T extends string = string>({
  categories,
  iconMap,
  activeCategory,
  onCategoryChange,
  highlightedCategories,
  isCompact,
  groups,
  panelId,
  attention,
  ariaLabel = "Settings categories",
}: SettingsNavProps<T>) {
  const [openedGroups, setOpenedGroups] = useState<Set<string>>(() => new Set());
  const navRef = useRef<HTMLElement>(null);
  const grouped = !isCompact && groups !== undefined && groups.length > 0;

  // The compact strip never scrolls (#6389), so only the wide layouts reveal.
  useRevealActiveItem(navRef, activeCategory, grouped ? "grouped" : isCompact ? "strip" : "flat");

  /** Whether a collapsible group shows its items right now. */
  const isGroupOpen = useCallback(
    (group: SettingsNavGroup<T>) =>
      !group.collapsible ||
      openedGroups.has(group.id) ||
      group.categories.includes(activeCategory) ||
      (highlightedCategories !== undefined &&
        group.categories.some((id) => highlightedCategories.has(id))),
    [openedGroups, activeCategory, highlightedCategories]
  );

  // Arrow keys move through the categories the user can see, across groups.
  const reachable = grouped
    ? groups.filter(isGroupOpen).flatMap((g) => g.categories as string[])
    : categories.map((c) => c.id);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const currentIndex = reachable.indexOf(activeCategory);
      if (e.key === "ArrowDown" || e.key === "ArrowRight") {
        e.preventDefault();
        onCategoryChange(reachable[(currentIndex + 1) % reachable.length] as T);
      } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
        e.preventDefault();
        onCategoryChange(reachable[(currentIndex - 1 + reachable.length) % reachable.length] as T);
      }
    },
    [reachable, activeCategory, onCategoryChange]
  );

  const renderItem = (
    cat: CategoryItem,
    group?: { id: string; collapsed: boolean },
    overflowed = false,
    labelled = false
  ) => {
    const Icon: LucideIcon = iconMap[cat.id as T];
    const isActive = cat.id === activeCategory;
    const isHighlighted = highlightedCategories ? highlightedCategories.has(cat.id as T) : true;
    // During a search the matches are what stands out, not the page shown before
    // it: a kept selection read as "your result is here" (#5860).
    const showsActive = isActive && !highlightedCategories;
    const mark = attention?.[cat.id as T];
    // The dot is hidden from assistive tech; the tab's name says it instead,
    // as the gear's does ("Updates, Update available").
    const name = mark ? `${cat.label}, ${mark.label}` : isCompact ? cat.label : undefined;
    const tab = (
      <button
        key={cat.id}
        role="tab"
        id={panelId ? settingsTabId(panelId, cat.id) : undefined}
        aria-controls={panelId}
        aria-selected={isActive}
        className={`settings-nav__item ${showsActive ? "settings-nav__item--active" : ""} ${!isHighlighted ? "settings-nav__item--dimmed" : ""} ${labelled ? "settings-nav__item--labelled" : ""}`}
        onClick={() => onCategoryChange(cat.id as T)}
        // The arrows live on the tabs, which hold the focus (roving tabindex).
        onKeyDown={handleKeyDown}
        tabIndex={isActive ? 0 : -1}
        data-testid={`settings-nav-${cat.id}`}
        // Lets a test harness find and open a folded group before clicking (#5561).
        data-nav-group={group?.id}
        data-group-collapsed={group?.collapsed ? "true" : undefined}
        // Icon-only in the compact strip: the label is its name and tooltip.
        aria-label={name}
        data-attention={mark?.tone}
        // Moved into the compact strip's More menu (#6389); kept, hidden, so
        // the tab list still names every category.
        hidden={overflowed || undefined}
        data-nav-overflow={overflowed ? "true" : undefined}
      >
        {/* Test hook: the product run checks the icon keeps its size (#5845). */}
        <Icon
          size={ICON_SIZE.md}
          aria-hidden="true"
          data-testid={`settings-category-icon-${cat.id}`}
        />
        <span className="settings-nav__label">{cat.label}</span>
        {mark && (
          <StatusDot
            tone={mark.tone}
            size="sm"
            className="settings-nav__dot"
            testId={`settings-nav-${cat.id}-dot`}
            ariaHidden
          />
        )}
      </button>
    );
    // A labelled tab says its name already; its tooltip would only repeat it.
    // Kept mounted (closed) rather than disabled, so the tab keeps its focus.
    if (isCompact && !overflowed) {
      return (
        <Tooltip
          key={cat.id}
          content={mark ? `${cat.label} · ${mark.label}` : cat.label}
          side="bottom"
          open={labelled && !mark ? false : undefined}
        >
          {tab}
        </Tooltip>
      );
    }
    // A wide tab shows its name, but the dot alone does not say what waits
    // (settings-1, #7524): its tooltip names the mark.
    return mark && !overflowed ? (
      <Tooltip key={cat.id} content={mark.label} side="right">
        {tab}
      </Tooltip>
    ) : (
      tab
    );
  };

  if (isCompact) {
    return (
      <SettingsNavStrip
        categories={categories}
        iconMap={iconMap}
        activeCategory={activeCategory}
        onCategoryChange={onCategoryChange as (category: string) => void}
        highlightedCategories={highlightedCategories as Set<string> | undefined}
        renderItem={(cat, overflowed, labelled) => renderItem(cat, undefined, overflowed, labelled)}
        attention={attention as Partial<Record<string, Attention>> | undefined}
        onArrowKey={handleKeyDown}
        ariaLabel={ariaLabel}
        groups={groups}
      />
    );
  }

  if (!grouped) {
    // Own provider, as the compact strip has: the wide tabs' mark tooltips
    // (#7524) must not depend on the host mounting one.
    return (
      <TooltipProvider>
        <div
          className="settings-nav"
          role="tablist"
          aria-label={ariaLabel}
          ref={navRef as React.RefObject<HTMLDivElement>}
          data-testid="settings-category-nav"
        >
          {categories.map((cat) => renderItem(cat))}
        </div>
      </TooltipProvider>
    );
  }

  const byId = new Map(categories.map((c) => [c.id, c]));
  const toggleGroup = (id: string) =>
    setOpenedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <TooltipProvider>
      <nav
        className="settings-nav settings-nav--grouped"
        aria-label={ariaLabel}
        ref={navRef}
        data-testid="settings-category-nav"
      >
        {groups.map((group) => {
          const open = isGroupOpen(group);
          const items = group.categories.flatMap((id) => {
            const cat = byId.get(id);
            return cat ? [cat] : [];
          });
          if (items.length === 0) return null;
          const headingId = `settings-navgroup-${group.id}`;
          // Forced open (active or matched item inside): the toggle cannot fold it.
          const forced = open && !openedGroups.has(group.id);
          return (
            <div key={group.id} className="settings-nav__group">
              {group.collapsible ? (
                <button
                  type="button"
                  id={headingId}
                  className="settings-nav__group-label settings-nav__group-toggle ui-hit-target ui-hit-target--box"
                  aria-expanded={open}
                  aria-disabled={forced || undefined}
                  onClick={() => !forced && toggleGroup(group.id)}
                  data-testid={`settings-navgroup-${group.id}-toggle`}
                >
                  <ChevronRight
                    size={ICON_SIZE.xs}
                    aria-hidden="true"
                    className={`settings-nav__group-chevron ${open ? "settings-nav__group-chevron--open" : ""}`}
                  />
                  <span className="settings-nav__group-name">
                    {group.label}
                    {/* Folded, it says what it holds (#5860). */}
                    {!open && (
                      <span
                        className="settings-nav__group-contents"
                        data-testid={`settings-navgroup-${group.id}-contents`}
                      >
                        {items.map((c) => c.label).join(", ")}
                      </span>
                    )}
                  </span>
                </button>
              ) : (
                <div
                  id={headingId}
                  className="settings-nav__group-label"
                  data-testid={`settings-navgroup-${group.id}`}
                >
                  {group.label}
                </div>
              )}
              <div
                role="tablist"
                aria-orientation="vertical"
                aria-labelledby={headingId}
                className="settings-nav__group-items"
                hidden={!open}
              >
                {items.map((cat) => renderItem(cat, { id: group.id, collapsed: !open }))}
              </div>
            </div>
          );
        })}
      </nav>
    </TooltipProvider>
  );
}

/** Scroll the nav's selected tab into view; a no-op while the nav is not laid out. */
function revealActive(nav: HTMLElement | null): void {
  const item = nav?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
  if (!item || typeof item.scrollIntoView !== "function") return;
  item.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/**
 * Keep the active category visible in the nav (#5633). The Advanced group sits
 * below the fold, so a category opened there (from a link, search or the arrow
 * keys) used to leave no highlighted item on screen. Reveals on every change of
 * the active category, and again when a hidden Settings tab becomes visible
 * (the nav grows from zero size), since a hidden element cannot be scrolled to.
 */
function useRevealActiveItem(
  navRef: React.RefObject<HTMLElement | null>,
  activeCategory: string,
  layout: string
): void {
  useEffect(() => {
    revealActive(navRef.current);
  }, [navRef, activeCategory, layout]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === "undefined") return;
    let wasHidden = nav.getClientRects().length === 0;
    const observer = new ResizeObserver(() => {
      const hidden = nav.getClientRects().length === 0;
      if (wasHidden && !hidden) revealActive(nav);
      wasHidden = hidden;
    });
    observer.observe(nav);
    return () => observer.disconnect();
  }, [navRef, layout]);
}
