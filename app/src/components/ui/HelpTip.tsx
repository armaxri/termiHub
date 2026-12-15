import React from "react";
import { createPortal } from "react-dom";
import * as RadixPopover from "@radix-ui/react-popover";
import { CircleHelp } from "lucide-react";
import { Button } from "./Button";
import { ICON_SIZE } from "./iconSize";
import { TOOLTIP_COLLISION_PADDING } from "./rowTooltipPlacement";
import { closeOpenTooltips } from "./Tooltip";
import { clock, type TimerHandle } from "@/utils/clock";
import "./ui.css";

/** How long the mouse rests on a "?" before its help peeks open (ms). */
export const HELP_TIP_HOVER_DELAY_MS = 400;
/**
 * Grace before a peeked help closes once the mouse leaves, so the pointer can
 * cross the gap from the "?" into the help to read or select it (ms).
 */
export const HELP_TIP_LEAVE_DELAY_MS = 150;

/** Props for the shared {@link HelpTip}. */
export interface HelpTipProps {
  /**
   * What the help is about, usually the field's visible label. The button is
   * named by {@link helpTipLabel}: "More about <name>".
   */
  name: string;
  /** The help itself: text, or a few short paragraphs. */
  children: React.ReactNode;
  /** Preferred side of the "?" to show on. Defaults to `"top"`. */
  side?: RadixPopover.PopoverContentProps["side"];
  /** Alignment along that side. Defaults to `"center"`. */
  align?: RadixPopover.PopoverContentProps["align"];
  /** Button size. Defaults to `"xs"`. */
  size?: "xs" | "sm";
  /** Extra class names for the "?" button. */
  className?: string;
  /** Test id of the "?" button; the help gets `<id>-content`. */
  "data-testid"?: string;
}

/**
 * "More about <name>". A sentence-case label reads on in lower case ("More
 * about scrollback buffer"); an acronym or a Title Case label keeps its
 * capitals ("More about SSH agent", "More about Connect Timeout").
 */
export function helpTipLabel(name: string): string {
  const sentenceCase = /^[A-Z][a-z]/.test(name) && !/\s[A-Z]/.test(name);
  return `More about ${sentenceCase ? `${name.charAt(0).toLowerCase()}${name.slice(1)}` : name}`;
}

/**
 * How the help is open: not at all, peeking under a resting mouse (it closes
 * when the mouse leaves), or pinned by a click, Enter or Space (it stays until
 * the "?" is pressed again, Escape, a click elsewhere or focus moves away).
 */
type OpenState = "closed" | "peek" | "pinned";

/**
 * The one "?" help affordance of the app (#6902): a toggletip.
 *
 * - **Click, Enter or Space toggles it.** A click on a help that is only
 *   peeking under the mouse pins it open instead of closing it, so the help
 *   never vanishes under the click that was meant to read it.
 * - **A resting mouse peeks it open** after {@link HELP_TIP_HOVER_DELAY_MS};
 *   it closes when the mouse leaves the "?" and the help.
 * - **Keyboard focus alone does not open it.** Tabbing through a form does not
 *   pop and announce every field's help; the "?" is a normal tab stop named
 *   "More about <field>" that says `aria-expanded`.
 * - **Escape, a click elsewhere or focus leaving closes it.** It is a Radix
 *   popover on the app's one layer stack, so Escape closes the help first and
 *   leaves a dialog or menu around it open.
 * - **It is announced.** Focus stays on the "?", and the help's text is written
 *   into a polite live region when it opens, so a screen reader speaks it.
 *   The region lives at the end of the body, not beside the "?", because the
 *   "?" often sits inside a field's `<label>` and would otherwise become part
 *   of the field's name.
 *
 * It carries no provider and works inside dialogs, settings pages and forms.
 */
export function HelpTip({
  name,
  children,
  side = "top",
  align = "center",
  size = "xs",
  className,
  "data-testid": testId,
}: HelpTipProps): React.ReactElement {
  const [state, setState] = React.useState<OpenState>("closed");
  const [spoken, setSpoken] = React.useState("");
  const contentRef = React.useRef<HTMLDivElement>(null);
  const timer = React.useRef<TimerHandle | null>(null);
  const open = state !== "closed";

  const clearTimer = React.useCallback(() => {
    if (timer.current !== null) clock.clearTimeout(timer.current);
    timer.current = null;
  }, []);
  React.useEffect(() => clearTimer, [clearTimer]);

  const schedule = React.useCallback(
    (next: OpenState, from: OpenState, ms: number) => {
      clearTimer();
      timer.current = clock.setTimeout(() => {
        timer.current = null;
        setState((s) => (s === from ? next : s));
      }, ms);
    },
    [clearTimer]
  );

  // The region is emptied on close, so the next open is a change a screen
  // reader announces ({@link SpeakOnMount} writes it once the help shows).
  React.useEffect(() => {
    if (!open) setSpoken("");
  }, [open]);

  // A help opening closes any tooltip showing, so two bubbles never stack.
  React.useEffect(() => {
    if (open) closeOpenTooltips();
  }, [open]);

  const onPointerEnter = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    if (state === "closed") schedule("peek", "closed", HELP_TIP_HOVER_DELAY_MS);
    else clearTimer();
  };
  const onPointerLeave = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    if (state === "closed") clearTimer();
    else if (state === "peek") schedule("closed", "peek", HELP_TIP_LEAVE_DELAY_MS);
  };

  return (
    <>
      <RadixPopover.Root
        open={open}
        onOpenChange={(next) => {
          // Radix asks to close on Escape, an outside click or focus leaving.
          // Opening is ours alone (the click handler below).
          if (!next) {
            clearTimer();
            setState("closed");
          }
        }}
      >
        <RadixPopover.Trigger asChild>
          <Button
            variant="ghost"
            size={size}
            iconOnly
            className={["ui-help-tip", className].filter(Boolean).join(" ")}
            icon={<CircleHelp size={ICON_SIZE.xs} aria-hidden="true" />}
            aria-label={helpTipLabel(name)}
            // Not a dialog: focus never moves into the help.
            aria-haspopup={undefined}
            onPointerEnter={onPointerEnter}
            onPointerLeave={onPointerLeave}
            onClick={(e) => {
              // Ours, not Radix's toggle: a click on a peeking help pins it.
              // Also keeps a "?" inside a <label> from activating the field,
              // and one inside a <form> from submitting it.
              e.preventDefault();
              e.stopPropagation();
              clearTimer();
              setState((s) => (s === "pinned" ? "closed" : "pinned"));
            }}
            data-testid={testId}
          />
        </RadixPopover.Trigger>
        <RadixPopover.Portal>
          <RadixPopover.Content
            ref={contentRef}
            className="ui-help-tip__content"
            side={side}
            align={align}
            sideOffset={6}
            collisionPadding={TOOLTIP_COLLISION_PADDING}
            // A note beside the "?", not a dialog: focus stays where it is.
            role={undefined}
            onOpenAutoFocus={(e) => e.preventDefault()}
            onCloseAutoFocus={(e) => e.preventDefault()}
            onPointerEnter={onPointerEnter}
            onPointerLeave={onPointerLeave}
            data-help-state={state}
            data-testid={testId ? `${testId}-content` : undefined}
          >
            {children}
            <SpeakOnMount from={contentRef} onSpeak={setSpoken} />
            <RadixPopover.Arrow className="ui-help-tip__arrow" />
          </RadixPopover.Content>
        </RadixPopover.Portal>
      </RadixPopover.Root>
      {createPortal(
        <div
          className="ui-visually-hidden"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-testid={testId ? `${testId}-announce` : undefined}
        >
          {spoken}
        </div>,
        document.body
      )}
    </>
  );
}

/**
 * Hands the help's text to the live region once the help is in the page.
 * Radix mounts the help a render after it is asked to open, so this sits
 * inside it rather than reading it when `open` flips. The always-mounted
 * region then changes from empty to the text, which a screen reader speaks.
 */
function SpeakOnMount({
  from,
  onSpeak,
}: {
  from: React.RefObject<HTMLElement | null>;
  onSpeak: (text: string) => void;
}): null {
  React.useEffect(() => {
    onSpeak(from.current?.textContent?.trim() ?? "");
  }, [from, onSpeak]);
  return null;
}
