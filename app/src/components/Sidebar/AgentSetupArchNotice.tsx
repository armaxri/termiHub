import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Button, Checkbox } from "@/components/ui";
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
  /**
   * Switch to the local-file source and open its picker: the unsupported-host
   * warning offers it where the problem is explained (#6793).
   */
  onChooseLocalFile: () => void;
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
  onChooseLocalFile,
}: AgentSetupArchNoticeProps) {
  if (!hostUnsupported && mismatchedBuild === null) return null;
  const host = `${hostOs} / ${hostArch}`;
  return (
    <div className="agent-setup-dialog__warning" data-testid="agent-setup-arch-warning">
      <MEANING_ICONS.warning
        className={`agent-setup-dialog__warning-icon ${MEANING_TONE_CLASS.warning}`}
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
            <div className="agent-setup-dialog__warning-action">
              <Button
                variant="secondary"
                size="sm"
                onClick={onChooseLocalFile}
                data-testid="agent-setup-arch-choose-local"
              >
                Choose local file…
              </Button>
            </div>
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
