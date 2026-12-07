import { AlertTriangle } from "lucide-react";
import { Checkbox } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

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
 * nothing when the selection matches the host.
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
  const host = `${hostOs} / ${hostArch}`;
  return (
    <div className="agent-setup-dialog__warning" data-testid="agent-setup-arch-warning">
      <AlertTriangle
        className="agent-setup-dialog__warning-icon"
        size={ICON_SIZE.md}
        aria-hidden="true"
      />
      <div className="agent-setup-dialog__warning-body">
        {hostUnsupported ? (
          <>
            <p className="agent-setup-dialog__warning-title">
              Unsupported processor: no agent is built for {host}
            </p>
            <p className="agent-setup-dialog__warning-text">
              Use a local binary built for {hostArch}. A build for another processor will not run on
              this host.
            </p>
          </>
        ) : (
          <p className="agent-setup-dialog__warning-title">
            {mismatchedBuild} is not the build for this host ({host})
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
      </div>
    </div>
  );
}
