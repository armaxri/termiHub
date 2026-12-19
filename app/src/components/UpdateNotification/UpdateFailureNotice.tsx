import { Disclosure } from "@/components/ui";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./UpdateFailureNotice.css";

/** Props for {@link UpdateFailureNotice}. */
export interface UpdateFailureNoticeProps {
  /** What happened, in one plain sentence. */
  summary: string;
  /** What to do next, in one plain sentence. */
  nextStep: string;
  /** The technical reason, behind a "Details" disclosure (selectable to copy). */
  details?: string | null;
  /** `data-testid` of the notice; its parts get `-summary`, `-details`. */
  testId: string;
  /**
   * The failure's kind (e.g. an `AppUpdateErrorKind`), exposed as `data-kind`
   * so tests bind to what failed rather than to its wording (#7308).
   */
  kind?: string;
}

/**
 * An update failure shown in place (#6898): the plain reason and the next step
 * always visible (never only in a tooltip), the raw reason one click away.
 * Used for a failed update check (Settings ▸ Updates) and a failed in-app
 * download or install (the update popup and Settings).
 */
export function UpdateFailureNotice({
  summary,
  nextStep,
  details,
  testId,
  kind,
}: UpdateFailureNoticeProps) {
  return (
    <div className="update-failure" role="alert" data-testid={testId} data-kind={kind}>
      <MEANING_ICONS.failure
        size={ICON_SIZE.xs}
        className={`update-failure__icon ${MEANING_TONE_CLASS.failure}`}
        aria-hidden="true"
      />
      <div className="update-failure__body">
        <p className="update-failure__text" data-testid={`${testId}-summary`}>
          {summary} {nextStep}
        </p>
        {details ? (
          <Disclosure className="update-failure__details" summary="Details">
            <code className="update-failure__raw" data-testid={`${testId}-details`}>
              {details}
            </code>
          </Disclosure>
        ) : null}
      </div>
    </div>
  );
}
