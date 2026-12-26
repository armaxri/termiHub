import { createElement, Fragment, type ReactNode } from "react";
import { Disclosure } from "../Disclosure";
import { t } from "@/i18n/catalog";
import type { ToastAction } from "./toast";

/**
 * What a toast shows under its title: the description, its details behind
 * the shared, keyboard-operable "Details" disclosure when there are any
 * (#7197, #8120), and its link (#8584).
 *
 * The toast and its Recent notifications row both draw it (#9109), so a
 * notification read again later has the same Details and link it had on the
 * toast. `testId` names the Details disclosure (`<testId>-details`); the link
 * carries its own `testId`.
 */
export function toastDescription(
  description: string | undefined,
  details: readonly string[] | undefined,
  testId: string | undefined,
  link?: ToastAction
): ReactNode {
  const hasDetails = details !== undefined && details.length > 0;
  if (!hasDetails && !link) return description;
  return createElement(
    Fragment,
    null,
    description && createElement("span", { className: "th-toast__summary" }, description),
    hasDetails &&
      createElement(
        Disclosure,
        {
          className: "th-toast__details",
          "data-testid": testId ? `${testId}-details` : undefined,
          summary: t("toast.details"),
        },
        createElement(
          "ul",
          null,
          details.map((line, i) => createElement("li", { key: i }, line))
        )
      ),
    link &&
      // The shared link button's look (`Button variant="link" size="xs"`); the
      // primitive itself is not imported, since it raises toasts (a cycle).
      createElement(
        "button",
        {
          type: "button",
          className: "ui-btn ui-btn--link ui-btn--xs th-toast__link",
          "data-testid": link.testId,
          onClick: link.onClick,
        },
        link.label
      )
  );
}
