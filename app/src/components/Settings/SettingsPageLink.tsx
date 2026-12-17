import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import type { SettingsCategory } from "./settingsRegistry";

/** Where a {@link SettingsPageLink} goes: a Settings page and, optionally, a part of it. */
export interface SettingsPageLinkTarget {
  /** The Settings category (page) to open. */
  category: SettingsCategory;
  /** A `data-settings-anchor` on that page to scroll to. */
  section?: string;
}

interface SettingsPageLinkProps {
  /** The page the link opens. */
  to: SettingsPageLinkTarget;
  /** The visible text; names the destination, e.g. "Open appearance". */
  children: ReactNode;
  /** An accessible name when the text alone is ambiguous on its page. */
  "aria-label"?: string;
  /** Kept stable: system tests click these links by id. */
  "data-testid": string;
}

/**
 * The one way a Settings page points to another Settings page (#8077): a
 * link-look button (link colour, underlined, thicker underline on hover and
 * focus) with a trailing chevron, opened through `openSettingsTab`. Used by
 * every "… is set under X" line (`settings-panel__link-line`), the
 * Accessibility rows for settings that live elsewhere, and rows whose only
 * action is to go to another page. Pages never build their own;
 * `settingsPageLink.guard.test.ts` enforces it.
 */
export function SettingsPageLink({
  to,
  children,
  "aria-label": ariaLabel,
  "data-testid": testId,
}: SettingsPageLinkProps) {
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  return (
    <Button
      variant="link"
      size="sm"
      className="settings-page-link"
      onClick={() =>
        openSettingsTab(
          to.section ? { category: to.category, section: to.section } : { category: to.category }
        )
      }
      aria-label={ariaLabel}
      data-testid={testId}
      data-settings-page-link={to.category}
    >
      {children}
      <ChevronRight size={ICON_SIZE.sm} aria-hidden="true" />
    </Button>
  );
}
