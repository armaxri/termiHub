import React from "react";
import * as RadixTooltip from "@radix-ui/react-tooltip";
import { BreakableToken } from "./BreakableToken";
import { TOOLTIP_COLLISION_PADDING, type RowTooltipPlacement } from "./rowTooltipPlacement";
import "./ui.css";

/**
 * The event every open Radix tooltip closes on: Radix fires it when another
 * tooltip opens, so only one ever shows (`TOOLTIP_OPEN` in
 * `@radix-ui/react-tooltip`).
 */
const RADIX_TOOLTIP_OPEN_EVENT = "tooltip.open";

/** Tells every {@link Tooltip} to skip its exit animation on the next close. */
const CLOSE_AT_ONCE_EVENT = "termihub.tooltip.close-at-once";

/**
 * Close every tooltip that shows now, e.g. because a dialog opens over it.
 *
 * A tooltip left open under a dialog keeps its own Escape listener, which was
 * registered before the dialog's and so runs first: it closes the tooltip and
 * marks the Escape handled, and the dialog stays open (#6219). Tooltips use a
 * second copy of Radix's layer stack, so they always count as the top layer.
 *
 * The tooltips are removed at once, not left to animate out: a tooltip stays
 * mounted, with that listener, until its exit ends, so an Escape pressed right
 * after the dialog opened was still lost (#6353, #6360). Removing them, rather
 * than switching their animation off, also covers a tooltip already fading out:
 * cancelling its fade left Radix waiting for an end that never came, so it
 * stayed on screen and took every Escape (#6422).
 */
export function closeOpenTooltips(): void {
  document.dispatchEvent(new CustomEvent(CLOSE_AT_ONCE_EVENT));
  document.dispatchEvent(new CustomEvent(RADIX_TOOLTIP_OPEN_EVENT));
}

/**
 * Whether this tooltip was told to close at once by {@link closeOpenTooltips}.
 * Cleared when it opens again (on its own or by its controlled `open`), so a
 * plain close keeps its exit animation.
 */
function useCloseAtOnce(open: boolean | undefined): [boolean, (open: boolean) => void, () => void] {
  const [atOnce, setAtOnce] = React.useState(false);
  React.useEffect(() => {
    const handle = () => setAtOnce(true);
    document.addEventListener(CLOSE_AT_ONCE_EVENT, handle);
    return () => document.removeEventListener(CLOSE_AT_ONCE_EVENT, handle);
  }, []);
  React.useEffect(() => {
    if (open) setAtOnce(false);
  }, [open]);
  const onOpenChange = React.useCallback((next: boolean) => {
    if (next) setAtOnce(false);
  }, []);
  const closeNow = React.useCallback(() => setAtOnce(true), []);
  return [atOnce, onOpenChange, closeNow];
}

/**
 * Whether `trigger` is off: natively disabled, or "off with a reason"
 * (`aria-disabled`, #9023), as a {@link Button} with a `disabledReason` is.
 */
function triggerOff(trigger: Element): boolean {
  return trigger.matches(':disabled, [aria-disabled="true"]');
}

/** Whether `trigger` has its own menu open, as a Radix menu trigger marks it. */
function ownMenuOpen(trigger: HTMLElement | null): boolean {
  return trigger?.getAttribute("aria-expanded") === "true";
}

/**
 * Whether a menu is open that `trigger` is not inside. A tooltip outside an
 * open menu never opens over it: one whose open lands after the menu opened
 * (a hover's open on a slow frame) was the top layer and took the Escape
 * meant for the menu, which stayed open (run 50632833197). A tooltip inside
 * the menu, on a cut item name (#6462), still opens, and so does one inside
 * an open sub-menu, which its parent menu does not contain (a bookmark's
 * folder, #9874).
 */
function menuOpenElsewhere(trigger: HTMLElement | null): boolean {
  if (typeof document === "undefined") return false;
  if (trigger?.closest('[role="menu"][data-state="open"]')) return false;
  const menus = document.querySelectorAll<HTMLElement>('[role="menu"][data-state="open"]');
  return Array.from(menus).some((menu) => !trigger || !menu.contains(trigger));
}

/**
 * Closes a showing tooltip at once when its own trigger opens a menu.
 *
 * A tooltip never shows over the menu its own trigger has open. Tooltips share
 * Radix's layer stack with menus (#6711), so a "…" button's tooltip left open
 * over its menu was the top layer and took the Escape meant to close the menu.
 * `close` runs only when a showing tooltip has to go, so a closed one never
 * re-renders for a menu opening.
 */
function useCloseOverOwnMenu(
  triggerRef: React.RefObject<HTMLElement | null>,
  attached: boolean,
  shown: () => boolean,
  close: () => void
): void {
  const latest = React.useRef({ shown, close });
  React.useLayoutEffect(() => {
    latest.current = { shown, close };
  });
  React.useEffect(() => {
    const trigger = triggerRef.current;
    if (!attached || !trigger) return;
    const observer = new MutationObserver(() => {
      if (ownMenuOpen(trigger) && latest.current.shown()) latest.current.close();
    });
    observer.observe(trigger, { attributes: true, attributeFilter: ["aria-expanded"] });
    return () => observer.disconnect();
  }, [triggerRef, attached]);
}

/**
 * Props for the shared {@link TooltipProvider} — a thin wrapper over Radix
 * `Tooltip.Provider`. Mount once at the app root so every {@link Tooltip} shares
 * one delay group (the first tooltip waits `delayDuration`; subsequent ones in
 * the same group open immediately while the group stays "warm").
 */
export interface TooltipProviderProps {
  /** Time in ms the pointer must rest before the first tooltip opens. */
  delayDuration?: number;
  /** How long the group stays warm after a tooltip closes (ms). */
  skipDelayDuration?: number;
  children: React.ReactNode;
}

/** How long the pointer rests before the first tooltip opens (ms). */
export const TOOLTIP_DELAY_MS = 400;

/** Whether a {@link TooltipProvider} is mounted above. */
const ProviderMounted = React.createContext(false);

/**
 * App-wide tooltip delay group. Mount once near {@link ToastProvider} at the app
 * root; individual {@link Tooltip}s do not need their own provider.
 */
export function TooltipProvider({
  delayDuration = TOOLTIP_DELAY_MS,
  skipDelayDuration = 200,
  children,
}: TooltipProviderProps): React.ReactElement {
  return (
    <RadixTooltip.Provider delayDuration={delayDuration} skipDelayDuration={skipDelayDuration}>
      <ProviderMounted.Provider value={true}>{children}</ProviderMounted.Provider>
    </RadixTooltip.Provider>
  );
}

/**
 * Props for the shared {@link Tooltip} primitive — a token-styled skin over
 * `@radix-ui/react-tooltip`. Wraps a single focusable trigger child and reveals
 * `content` on hover/focus with correct `role="tooltip"` / `aria-describedby`
 * wiring from Radix.
 *
 * A tooltip is **not** an accessible name: keep an `aria-label` on the trigger
 * when the visible name is only conveyed through the tooltip.
 */
export interface TooltipProps {
  /** The hover/focus help text (string or rich node). */
  content: React.ReactNode;
  /** The single focusable element the tooltip describes. */
  children: React.ReactElement;
  /** Preferred side of the trigger to render on. Defaults to `"right"`. */
  side?: RadixTooltip.TooltipContentProps["side"];
  /** Alignment along the chosen side. Defaults to `"center"`. */
  align?: RadixTooltip.TooltipContentProps["align"];
  /** Gap in px between trigger and tooltip. Defaults to `6`. */
  sideOffset?: number;
  /**
   * Room in px the tooltip keeps from the window edge (#6493): it shifts and
   * narrows to stay inside the window. Defaults to `8`.
   */
  collisionPadding?: number;
  /**
   * Where it opens, measured from the trigger each time it opens (#8756):
   * the side and gap to use, or `null` for `side` and `sideOffset`. For a
   * trigger that may sit in a popover's list, whose tooltip goes beside the
   * list instead of on its neighbouring rows.
   */
  placeAt?: (trigger: HTMLElement) => RowTooltipPlacement | null;
  /** Disable the tooltip without unmounting the trigger. */
  disabled?: boolean;
  /**
   * Close as soon as the pointer leaves the trigger, instead of keeping the
   * tooltip open while the pointer crosses toward it. A row name's tooltip
   * (#8234): the pointer leaving the name for the row's own actions (star,
   * Start, "…") closes it, so nothing hangs beside the button it aims at.
   */
  closeOnLeave?: boolean;
  /**
   * Controlled open state. Leave unset for the default hover/focus behaviour;
   * pass it (with {@link TooltipProps.onOpenChange}) to veto opening — e.g. a
   * truncated label that only explains itself when it is actually clipped.
   */
  open?: boolean;
  /** Called when Radix wants to open or close the tooltip. */
  onOpenChange?: (open: boolean) => void;
  /** Test hook forwarded to the tooltip content. */
  "data-testid"?: string;
}

/**
 * The single shared tooltip primitive. Prefer this over a bare `title=`
 * attribute so hover help is consistent, themed, and keyboard/focus accessible.
 * Shares the delay group of the {@link TooltipProvider} at the app root; outside one, it brings its own.
 */
export function Tooltip({
  content,
  children,
  side = "right",
  align = "center",
  sideOffset = 6,
  collisionPadding = TOOLTIP_COLLISION_PADDING,
  placeAt,
  disabled,
  closeOnLeave = false,
  open,
  onOpenChange,
  ...rest
}: TooltipProps): React.ReactElement {
  const mounted = React.useContext(ProviderMounted);
  const [closeAtOnce, trackOpen, closeNow] = useCloseAtOnce(open);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  // Held here rather than in Radix so an open over the trigger's own menu can
  // be vetoed.
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  // Set the moment Radix asks, ahead of the render that shows the tooltip: a
  // click can open the menu before a hover's open has rendered.
  const askedOpen = React.useRef(false);
  const [placed, setPlaced] = React.useState<RowTooltipPlacement | null>(null);
  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      if (next && (ownMenuOpen(triggerRef.current) || menuOpenElsewhere(triggerRef.current)))
        return;
      // Measured as it opens: the trigger may have moved since (#8756).
      if (next && placeAt && triggerRef.current) setPlaced(placeAt(triggerRef.current));
      askedOpen.current = next;
      trackOpen(next);
      // Held shut by its caller (`open={false}`), it remembers nothing: Radix
      // never reports the close of an open it was refused, so a hover or
      // focus then would leave it stuck open the moment the hold lifts (#9292).
      setUncontrolledOpen(open === undefined ? next : false);
      onOpenChange?.(next);
    },
    [trackOpen, onOpenChange, placeAt, open]
  );
  const shown = React.useCallback(() => open ?? askedOpen.current, [open]);
  const closeOverMenu = React.useCallback(() => {
    // Drop the content outright, so it leaves the layer stack now and not
    // after its exit animation (#6422).
    closeNow();
    handleOpenChange(false);
  }, [closeNow, handleOpenChange]);
  useCloseOverOwnMenu(triggerRef, !disabled, shown, closeOverMenu);
  // Radix closes on leave only when its last-rendered `open` was true: a leave
  // in the same frame as the move that opened it (a row's actions revealed
  // under the pointer shrink the name it just entered) is dropped and the
  // tooltip stays open. Closed here, whatever Radix last saw.
  const closeOnPointerLeave = React.useCallback(() => {
    if (askedOpen.current) handleOpenChange(false);
  }, [handleOpenChange]);
  // An off trigger's tooltip, its reason, closes on the leave too (#10090).
  // Radix keeps a tooltip open past the leave while the pointer may cross to
  // it, and closes it only on a later move outside that path: a pointer that
  // stops, or jumps away in one move, sends none, so the reason stayed on
  // screen. Nothing on the way is worth reaching for: the content never takes
  // the pointer (#6711).
  const handlePointerLeave = React.useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (closeOnLeave || triggerOff(event.currentTarget)) closeOnPointerLeave();
    },
    [closeOnLeave, closeOnPointerLeave]
  );

  if (disabled) {
    return children;
  }

  const root = (
    <RadixTooltip.Root
      open={open ?? uncontrolledOpen}
      onOpenChange={handleOpenChange}
      disableHoverableContent={closeOnLeave || undefined}
    >
      <RadixTooltip.Trigger asChild ref={triggerRef} onPointerLeave={handlePointerLeave}>
        {children}
      </RadixTooltip.Trigger>
      {/* Told to close at once: drop the content outright, whatever phase it is
          in, instead of waiting on Radix Presence for an exit to end (#6422). */}
      {!closeAtOnce && (
        <RadixTooltip.Portal>
          <RadixTooltip.Content
            className="ui-tooltip__content"
            side={placed?.side ?? side}
            align={align}
            sideOffset={placed?.sideOffset ?? sideOffset}
            collisionPadding={collisionPadding}
            data-testid={rest["data-testid"]}
          >
            {/* A long path, host or URL wraps at its joints, never past the
                tooltip's edge (#6493). */}
            {typeof content === "string" ? <BreakableToken text={content} /> : content}
            <RadixTooltip.Arrow className="ui-tooltip__arrow" />
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      )}
    </RadixTooltip.Root>
  );
  // A tooltip outside the app's provider (a crash screen, a component on its
  // own) brings its own, with the app's delay, rather than throwing.
  return mounted ? (
    root
  ) : (
    <RadixTooltip.Provider delayDuration={TOOLTIP_DELAY_MS}>{root}</RadixTooltip.Provider>
  );
}

/** Props for {@link TooltipLines}. */
export interface TooltipLinesProps {
  /** The lead sentence first, then the details. */
  lines: readonly string[];
}

/**
 * Multi-line tooltip content: the first line is the lead, the rest explain it.
 * For help that is too long for one run of text. A long path, host or URL in
 * a line wraps at its joints (#6493).
 */
export function TooltipLines({ lines }: TooltipLinesProps): React.ReactElement {
  return (
    <span className="ui-tooltip__lines">
      {lines.map((line) => (
        <BreakableToken className="ui-tooltip__line" key={line} text={line} />
      ))}
    </span>
  );
}
