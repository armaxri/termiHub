import { useAppStore } from "@/store/appStore";
import { describeAppUpdateError } from "./appUpdateError";
import { UpdateFailureNotice } from "./UpdateFailureNotice";

/** Props for {@link AppUpdateFailureLine}. */
export interface AppUpdateFailureLineProps {
  /** The version on offer: a failure of another version is not shown. */
  version: string;
  /** `data-testid` of the notice. */
  testId: string;
}

/**
 * The last in-app update failure for `version`, kept in place under the update
 * actions (#6898) so it is still readable after the toast is gone. Renders
 * nothing while there is none or while a new download runs. The notice carries
 * the failure's kind as `data-kind`, which the update rehearsal asserts (#7308).
 */
export function AppUpdateFailureLine({ version, testId }: AppUpdateFailureLineProps) {
  const failure = useAppStore((s) => s.appUpdateFailure);
  if (!failure || failure.version !== version) return null;
  const copy = describeAppUpdateError(failure.kind);
  return (
    <UpdateFailureNotice
      summary={copy.summary}
      nextStep={copy.nextStep}
      details={failure.message}
      testId={testId}
      kind={failure.kind}
    />
  );
}
