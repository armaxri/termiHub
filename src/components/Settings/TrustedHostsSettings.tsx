import { RdpTrustSettings } from "./RdpTrustSettings";
import { SshTrustSettings } from "./SshTrustSettings";
import { ImportedWorkspaceConfirmations } from "./ImportedWorkspaceConfirmations";

interface TrustedHostsSettingsProps {
  visibleFields?: Set<string>;
  /** Whether experimental features are on: RDP is gated with the graphical types (#5365). */
  experimental: boolean;
}

/**
 * Settings ▸ Security and data ▸ Trusted hosts (#6677): the SSH host keys and
 * RDP certificates the user chose to trust, and the imported workspace
 * commands and connections confirmed on this machine. They sat at the bottom
 * of Security until #6677; the stored trust lists are unchanged.
 */
export function TrustedHostsSettings({ visibleFields, experimental }: TrustedHostsSettingsProps) {
  const show = (field: string): boolean => !visibleFields || visibleFields.has(field);

  return (
    <>
      <SshTrustSettings visibleFields={visibleFields} />
      {experimental && <RdpTrustSettings visibleFields={visibleFields} />}
      {show("workspaceImportConfirmations") && (
        <div className="settings-panel__category">
          <ImportedWorkspaceConfirmations />
        </div>
      )}
    </>
  );
}
