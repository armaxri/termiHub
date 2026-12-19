import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import type { SshConfigImportConnection } from "@/types/connection";
import "./SshConfigImportWarnings.css";

/** Props for {@link SshConfigImportWarnings}. */
interface SshConfigImportWarningsProps {
  /** The imported host whose warnings to list. */
  connection: SshConfigImportConnection;
  /**
   * Id for the warnings element, so the row's control can point at it with
   * `aria-describedby` (#7820). Only rendered when the host has warnings.
   */
  id?: string;
}

/** Whether `connection` has any warning to show ({@link SshConfigImportWarnings}). */
export function hasSshConfigImportWarnings(connection: SshConfigImportConnection): boolean {
  return (connection.warnings ?? []).length > 0;
}

/**
 * The `~/.ssh/config` directives a host uses that the imported connection
 * cannot carry (#7756) — `ProxyCommand`, `HostKeyAlias`, known-hosts files,
 * extra `IdentityFile`s — shown under the host in the import preview so
 * nothing is dropped silently. Styled as the shared warning hint (the same
 * look as a form field's warning hint). Renders nothing for a host without any.
 *
 * Rendered as `<span>` lines, not a list (#7820): the warnings sit inside a
 * row `<label>` (bulk import) or `<button>` (single-host import), which may
 * only hold phrasing content. The row's control names the warnings element in
 * `aria-describedby`, so a screen reader reads them as its description.
 */
export function SshConfigImportWarnings({ connection, id }: SshConfigImportWarningsProps) {
  const warnings = connection.warnings ?? [];
  if (warnings.length === 0) return null;
  return (
    <span
      id={id}
      className="ssh-config-import__warnings"
      data-testid={`ssh-config-import-warnings-${connection.name}`}
    >
      {warnings.map((warning) => (
        <span key={warning.message} className="ui-field__hint ui-field__hint--warning">
          <MEANING_ICONS.warning
            className={`ui-field__hint-icon ${MEANING_TONE_CLASS.warning}`}
            aria-hidden="true"
          />
          <span>{warning.message}</span>
        </span>
      ))}
    </span>
  );
}
