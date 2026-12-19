import { ChevronRight } from "lucide-react";
import React from "react";

import { ICON_SIZE } from "./iconSize";

/** Props for {@link Disclosure}. */
export interface DisclosureProps extends Omit<
  React.DetailsHTMLAttributes<HTMLDetailsElement>,
  "children"
> {
  /** The always-visible line that opens and closes the content. */
  summary: React.ReactNode;
  /** Extra attributes for the `<summary>` (a `data-testid`, a class). */
  summaryProps?: React.HTMLAttributes<HTMLElement> & { "data-testid"?: string };
  /** Test id of the `<details>`. */
  "data-testid"?: string;
  /** What opens under the summary. */
  children?: React.ReactNode;
}

/**
 * The one disclosure (#8120): a native, keyboard-operable `<details>` whose
 * summary leads with the app's chevron (right when closed, down when open), the
 * same glyph and turn as a collapsible sidebar section. The browser's own
 * ▶/▼ marker is hidden. Every "Details" / "Show more" disclosure uses it;
 * `disclosure.guard.test.ts` rejects a bare `<details>` anywhere else.
 */
export const Disclosure = React.forwardRef<HTMLDetailsElement, DisclosureProps>(function Disclosure(
  { summary, summaryProps, className, children, ...rest },
  ref
) {
  const { className: summaryClassName, ...summaryRest } = summaryProps ?? {};
  return (
    <details
      ref={ref}
      className={className ? `ui-disclosure ${className}` : "ui-disclosure"}
      {...rest}
    >
      <summary
        className={
          summaryClassName ? `ui-disclosure__summary ${summaryClassName}` : "ui-disclosure__summary"
        }
        {...summaryRest}
      >
        <ChevronRight size={ICON_SIZE.sm} aria-hidden="true" className="ui-disclosure__chevron" />
        {summary}
      </summary>
      {children}
    </details>
  );
});
