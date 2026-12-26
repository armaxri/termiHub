import { ArrowUpRight } from "lucide-react";
import { ICON_SIZE } from "./iconSize";

/**
 * Said after the label of every action that opens the browser (#9112), so a
 * screen reader hears where it goes before it activates it.
 */
export const OPENS_IN_BROWSER = "(opens in browser)";

/**
 * The accessible name of an action that opens the browser: `label` followed by
 * {@link OPENS_IN_BROWSER}. For callers that pass their own `aria-label`.
 */
export function opensInBrowserLabel(label: string): string {
  return `${label} ${OPENS_IN_BROWSER}`;
}

/**
 * The one "opens in your browser" marker (#9112): a small trailing arrow after
 * the label, plus {@link OPENS_IN_BROWSER} for assistive technology. `Button`
 * and `MenuItem` draw it for `opensExternal`; nothing else draws it, and no
 * action that opens the browser draws its own glyph (same look, same code).
 *
 * The visually hidden text is left out when the caller set its own
 * `aria-label`: the label already carries the words then, and the content is
 * not read.
 */
export function ExternalMark({ withText = true }: { withText?: boolean }) {
  return (
    <>
      <ArrowUpRight
        size={ICON_SIZE.xs}
        className="ui-external-mark"
        aria-hidden="true"
        data-testid="external-mark"
      />
      {withText ? <span className="ui-visually-hidden"> {OPENS_IN_BROWSER}</span> : null}
    </>
  );
}
