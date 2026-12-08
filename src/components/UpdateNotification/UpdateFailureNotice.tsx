import { XCircle } from "lucide-react";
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
}: UpdateFailureNoticeProps) {
  return (
    <div className="update-failure" role="alert" data-testid={testId}>
      <XCircle size={ICON_SIZE.xs} className="update-failure__icon" aria-hidden="true" />
      <div className="update-failure__body">
        <p className="update-failure__text" data-testid={`${testId}-summary`}>
          {summary} {nextStep}
        </p>
        {details ? (
          <details className="update-failure__details">
            <summary>Details</summary>
            <code className="update-failure__raw" data-testid={`${testId}-details`}>
              {details}
            </code>
          </details>
        ) : null}
      </div>
    </div>
  );
}
