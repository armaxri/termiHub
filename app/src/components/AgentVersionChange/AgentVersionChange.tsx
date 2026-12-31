import "./AgentVersionChange.css";

/** Props for {@link AgentVersionChange}. */
export interface AgentVersionChangeProps {
  /** The agent's installed version, or `null` when it is not known. */
  installedVersion: string | null | undefined;
  /** The version the update installs, or `null` when it is not known. */
  availableVersion: string | null | undefined;
  /** `data-testid` of the block. */
  testId: string;
}

/** "v0.4.0", or "unknown" for a version that is not known. */
function shown(version: string | null | undefined): string {
  return version ? `v${version}` : "unknown";
}

/**
 * The Installed → Available block an agent update opens with (#9962). The
 * Update agent confirm for a connected agent and the setup dialog in update
 * mode, for an agent too old to connect, both lead with it: the same task
 * reads the same way, whichever backend path runs it.
 */
export function AgentVersionChange({
  installedVersion,
  availableVersion,
  testId,
}: AgentVersionChangeProps) {
  return (
    <dl className="agent-version-change" data-testid={testId}>
      <div className="agent-version-change__line">
        <dt className="agent-version-change__label">Installed</dt>
        <dd className="agent-version-change__value">{shown(installedVersion)}</dd>
      </div>
      <div className="agent-version-change__line">
        <dt className="agent-version-change__label">Available</dt>
        <dd className="agent-version-change__value">{shown(availableVersion)}</dd>
      </div>
    </dl>
  );
}
