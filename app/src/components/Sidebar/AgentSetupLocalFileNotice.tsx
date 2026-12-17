import { ShieldCheck, ShieldX } from "lucide-react";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { LocalAgentBinaryCheck } from "@/types/generated/LocalAgentBinaryCheck";
import { AgentSetupUnverifiedNotice } from "./AgentSetupUnverifiedNotice";

/** Props for {@link AgentSetupLocalFileNotice}. */
export interface AgentSetupLocalFileNoticeProps {
  /** The backend's verdict on the file; `null` until it is known. */
  check: LocalAgentBinaryCheck | null;
  /** The user confirmed installing an unverified file. */
  allowUnverified: boolean;
  onAllowUnverifiedChange: (allow: boolean) => void;
}

/**
 * What the local-file source says about the chosen file (#7776): verified by
 * its `.sig` sidecar, refused (a signature that does not verify, or an
 * unreadable file), or else not verified and needing a confirmation (#7672).
 */
export function AgentSetupLocalFileNotice({
  check,
  allowUnverified,
  onAllowUnverifiedChange,
}: AgentSetupLocalFileNoticeProps) {
  if (check?.status === "verified") {
    return (
      <div className="agent-setup-dialog__verified" data-testid="agent-setup-local-verified">
        <ShieldCheck
          className="agent-setup-dialog__verified-icon"
          size={ICON_SIZE.md}
          aria-hidden="true"
        />
        <span>Verified: signed with a termiHub key.</span>
      </div>
    );
  }
  if (check?.status === "rejected") {
    return (
      <div
        className="agent-setup-dialog__warning"
        role="alert"
        data-testid="agent-setup-local-rejected"
      >
        <ShieldX
          className="agent-setup-dialog__warning-icon"
          size={ICON_SIZE.md}
          aria-hidden="true"
        />
        <div className="agent-setup-dialog__warning-body">
          <p className="agent-setup-dialog__warning-title">termiHub will not install this file</p>
          <p className="agent-setup-dialog__warning-text">{check.reason}</p>
        </div>
      </div>
    );
  }
  return (
    <AgentSetupUnverifiedNotice
      allowUnverified={allowUnverified}
      onAllowUnverifiedChange={onAllowUnverifiedChange}
    />
  );
}
