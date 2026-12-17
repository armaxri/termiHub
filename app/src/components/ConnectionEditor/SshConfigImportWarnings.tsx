import { TriangleAlert } from "lucide-react";
import type { SshConfigImportConnection } from "@/types/connection";
import "./SshConfigImportWarnings.css";

/** Props for {@link SshConfigImportWarnings}. */
interface SshConfigImportWarningsProps {
  /** The imported host whose warnings to list. */
  connection: SshConfigImportConnection;
}

/**
 * The `~/.ssh/config` directives a host uses that the imported connection
 * cannot carry (#7756) — `ProxyCommand`, `HostKeyAlias`, known-hosts files,
 * extra `IdentityFile`s — listed under the host in the import preview so
 * nothing is dropped silently. Styled as the shared warning hint (the same
 * look as a form field's warning hint). Renders nothing for a host without any.
 */
export function SshConfigImportWarnings({ connection }: SshConfigImportWarningsProps) {
  const warnings = connection.warnings ?? [];
  if (warnings.length === 0) return null;
  return (
    <ul
      className="ssh-config-import__warnings"
      data-testid={`ssh-config-import-warnings-${connection.name}`}
    >
      {warnings.map((warning) => (
        <li key={warning.message} className="ui-field__hint ui-field__hint--warning">
          <TriangleAlert className="ui-field__hint-icon" aria-hidden="true" />
          <span>{warning.message}</span>
        </li>
      ))}
    </ul>
  );
}
