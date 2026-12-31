import { Callout, Checkbox } from "@/components/ui";
import { hostSystem } from "./agentSetupSystem";

/** Props for {@link AgentSetupArchNotice}. */
export interface AgentSetupArchNoticeProps {
  /** The host's `uname -s`, as detected. */
  hostOs: string;
  /** The host's `uname -m`, as detected. */
  hostArch: string;
  /** No agent is built for the host's processor. */
  hostUnsupported: boolean;
  /**
   * The build the user picked for a download, when it is not the host's own:
   * the override checkbox is shown for it. `null` when nothing needs one.
   */
  mismatchedBuild: string | null;
  /** The user confirmed installing {@link mismatchedBuild} anyway. */
  allowMismatch: boolean;
  onAllowMismatchChange: (allow: boolean) => void;
}

/**
 * The agent setup's architecture warning (#6659): says when no agent is built
 * for the host's processor and what to do, and asks for an explicit
 * confirmation before a build for another processor is installed. Renders
 * nothing when the selection matches the host. The way forward on an
 * unsupported host is the local file source, chosen and listed right below it.
 */
export function AgentSetupArchNotice({
  hostOs,
  hostArch,
  hostUnsupported,
  mismatchedBuild,
  allowMismatch,
  onAllowMismatchChange,
}: AgentSetupArchNoticeProps) {
  if (!hostUnsupported && mismatchedBuild === null) return null;
  const host = hostSystem(hostOs, hostArch);
  return (
    <Callout
      tone="warning"
      title={
        hostUnsupported
          ? `Unsupported processor: no agent is built for ${host}`
          : `${mismatchedBuild} is not the build for this host (${host})`
      }
      data-testid="agent-setup-arch-warning"
    >
      {hostUnsupported && (
        // The local file source is chosen and leads the list right under this
        // warning, with its own Browse: no second picker here (#8519).
        <p>
          Use an agent file built for {hostArch} (below). A build for another processor will not
          start on this host.
        </p>
      )}
      {mismatchedBuild !== null && (
        <div className="agent-setup-dialog__checkbox-row">
          <Checkbox
            id="agent-setup-allow-mismatch"
            checked={allowMismatch}
            onCheckedChange={onAllowMismatchChange}
            data-testid="agent-setup-allow-mismatch"
          />
          <label htmlFor="agent-setup-allow-mismatch">
            Install {mismatchedBuild} anyway: I have checked that it runs on this host
          </label>
        </div>
      )}
    </Callout>
  );
}
