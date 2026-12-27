import { keptUserNote } from "@/utils/quickConnect";

/**
 * The line under Username when a target typed into Host named a different user
 * than the one Username already held (#9357): the held user is kept, and the
 * field says so. The connection form and a jump host's fields both show it, so
 * the two read the same.
 */
export function HostSplitNote({
  keptUser,
  testIdBase,
}: {
  keptUser: { kept: string; typed: string };
  /** The Username field's test-id base (`field-username`, `jump-host-0-username`). */
  testIdBase: string;
}) {
  return (
    <p className="settings-form__hint" role="status" data-testid={`${testIdBase}-kept-user`}>
      {keptUserNote(keptUser)}
    </p>
  );
}
