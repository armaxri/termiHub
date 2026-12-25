import type { CSSProperties } from "react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { tf } from "@/i18n/catalog";
import { Button } from "../Button";
import { ICON_SIZE } from "../iconSize";
import { openNotificationHistory } from "./toastHistory";
import { useStackOverflow } from "./toastStackModel";

const FailureIcon = MEANING_ICONS.failure;

/** Props of {@link ToastMoreRow}. */
export interface ToastMoreRowProps {
  /** Where it sits: under the stack, at the stack's own edge offsets. */
  style: CSSProperties;
  /**
   * Set in a short window's collapsed stack (#8766): pressing the row shows
   * the toasts out of view in the stack instead of opening the history.
   */
  onExpand?: () => void;
}

/**
 * The "+N more" row under the toast stack (#8553): shown while toasts are out
 * of view, past the stack's visible limit or held back, so none is hidden
 * silently. With a failure among them it says how many failed and draws the
 * failure glyph in its tone. Pressing it opens "Recent notifications", which
 * lists them all with their buttons. In a short window's collapsed stack
 * (#8766, `onExpand`) it first expands the stack in place, a disclosure with
 * `aria-expanded="false"`; the same row, the same look.
 */
export function ToastMoreRow({ style, onExpand }: ToastMoreRowProps) {
  const { hidden, hiddenFailures } = useStackOverflow();
  if (hidden === 0) return null;
  const text =
    hiddenFailures > 0
      ? tf("toast.more.failed", { count: hidden, failed: hiddenFailures })
      : tf("toast.more", { count: hidden });
  const one = hidden === 1;
  const label = onExpand
    ? one
      ? tf("toast.more.expand.one", { count: hidden })
      : tf("toast.more.expand.other", { count: hidden })
    : one
      ? tf("toast.more.label.one", { count: hidden })
      : tf("toast.more.label.other", { count: hidden });
  return (
    <div className="th-toast-more" style={style} data-testid="toast-more">
      <Button
        variant="secondary"
        size="sm"
        className="th-toast-more__button"
        data-testid="toast-more-button"
        data-hidden={hidden}
        data-hidden-failures={hiddenFailures}
        data-expands={onExpand ? "true" : undefined}
        aria-expanded={onExpand ? false : undefined}
        aria-label={`${text}: ${label}`}
        title={label}
        icon={
          hiddenFailures > 0 ? (
            <FailureIcon size={ICON_SIZE.xs} className={MEANING_TONE_CLASS.failure} aria-hidden />
          ) : undefined
        }
        onClick={onExpand ?? openNotificationHistory}
      >
        {text}
      </Button>
    </div>
  );
}
