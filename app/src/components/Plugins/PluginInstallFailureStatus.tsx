import { InlineStatus, ModalFootStatus } from "@/components/ui";

/** Why an install failed, as the install dialogs show it (#9844). */
export interface PluginInstallFailure {
  /** What did not happen: "Couldn't install “Docker Exec”". */
  title: string;
  /** Why, when the backend said: "No space left on device". */
  reason?: string;
}

/** Props for {@link PluginInstallFailureStatus}. */
export interface PluginInstallFailureStatusProps {
  /** The failure to show, or `null` while there is none. */
  failure: PluginInstallFailure | null;
}

/**
 * A failed install or update, said inside the dialog the user confirmed it in
 * (#9844): an error line in the footer's status row, above Cancel and the
 * confirm button, which stay there to try again or give up. The install
 * dialog and its version- and publisher-key prompts show it the same way.
 */
export function PluginInstallFailureStatus({ failure }: PluginInstallFailureStatusProps) {
  if (!failure) return null;
  return (
    <ModalFootStatus>
      <InlineStatus
        kind="error"
        role="alert"
        testId="plugin-install-error"
        message={failure.reason ? `${failure.title}: ${failure.reason}` : failure.title}
      />
    </ModalFootStatus>
  );
}
