import { ShieldCheck, ShieldX } from "lucide-react";
import { Callout } from "@/components/ui";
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
      <Callout tone="success" icon={<ShieldCheck />} data-testid="agent-setup-local-verified">
        Verified: signed with a termiHub key.
      </Callout>
    );
  }
  if (check?.status === "rejected") {
    return (
      <Callout
        tone="danger"
        role="alert"
        icon={<ShieldX />}
        title="termiHub will not install this file"
        data-testid="agent-setup-local-rejected"
      >
        {check.reason}
      </Callout>
    );
  }
  return (
    <AgentSetupUnverifiedNotice
      allowUnverified={allowUnverified}
      onAllowUnverifiedChange={onAllowUnverifiedChange}
    />
  );
}
