import { useState, useEffect, useCallback } from "react";
import { rdpTrustList, rdpTrustForget, type RdpTrustedHost } from "@/services/api";
import { Button, Tooltip, EmptyState, FingerprintText, toast } from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { CLEAR_ACTION_LABELS } from "./clearActionLabels";
import { ClearDataButton } from "./ClearDataButton";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface RdpTrustSettingsProps {
  visibleFields?: Set<string>;
}

/**
 * Settings section to review and revoke remembered RDP server-certificate trust
 * (#1784). Lists each host trusted via the interactive cert-trust prompt (#1767)
 * and lets the user forget a single fingerprint or a whole host, so the next
 * connect to that host prompts again.
 */
export function RdpTrustSettings({ visibleFields }: RdpTrustSettingsProps) {
  const [hosts, setHosts] = useState<RdpTrustedHost[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      setHosts(await rdpTrustList());
    } catch (err) {
      const message = errorMessage(err);
      frontendLog("rdp_trust_settings", `failed to load trust store: ${message}`);
      toast.failure({ title: `Couldn't load remembered RDP certificates`, reason: message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleForgetFingerprint = useCallback(async (host: string, fingerprint: string) => {
    try {
      await rdpTrustForget(host, fingerprint);
      // Drop the fingerprint locally, and the host once its last one is gone —
      // matching the backend, which removes an emptied host so it re-prompts.
      setHosts((prev) =>
        prev
          .map((h) =>
            h.host === host
              ? { ...h, fingerprints: h.fingerprints.filter((f) => f !== fingerprint) }
              : h
          )
          .filter((h) => h.fingerprints.length > 0)
      );
    } catch (err) {
      const message = errorMessage(err);
      toast.failure({ title: `Couldn't revoke certificate`, reason: message });
      throw err; // keep the async Button in its error path (no success flash)
    }
  }, []);

  const handleForgetHost = useCallback(async (host: string) => {
    try {
      await rdpTrustForget(host);
      setHosts((prev) => prev.filter((h) => h.host !== host));
    } catch (err) {
      const message = errorMessage(err);
      toast.failure({ title: `Couldn't forget host`, reason: message });
      throw err; // keep the async Button in its error path (no success flash)
    }
  }, []);

  if (visibleFields && !visibleFields.has("rdpTrustedCertificates")) return null;

  return (
    <div className="settings-panel__category">
      <div className="settings-panel__section" data-testid="settings-rdp-trust">
        <SettingsSectionHeading>Remembered RDP certificates</SettingsSectionHeading>
        <p className="settings-panel__description">
          Hosts whose RDP server certificate you chose to trust (“Accept for host”) are remembered
          here. Revoke a single fingerprint or forget a host to be prompted again on the next
          connect.
        </p>

        {loading ? (
          <EmptyState variant="panel" loading />
        ) : hosts.length === 0 ? (
          <EmptyState
            variant="panel"
            title="No remembered RDP certificates."
            data-testid="rdp-trust-empty"
          />
        ) : (
          hosts.map((h) => (
            <div key={h.host} className="settings-panel__field" data-testid="rdp-trust-host">
              <div className="settings-panel__section-header">
                <h4 className="settings-panel__subsection-title">{h.host}</h4>
                <ClearDataButton
                  onClick={() => handleForgetHost(h.host)}
                  errorToast={false}
                  aria-label={`Forget all remembered certificates for ${h.host}`}
                >
                  {CLEAR_ACTION_LABELS.forgetHost}
                </ClearDataButton>
              </div>
              <ul className="settings-panel__file-list">
                {h.fingerprints.map((fp) => (
                  <li key={fp} className="settings-panel__file-item settings-panel__trust-item">
                    {/* The full fingerprint, never ellipsized (#6704): a user
                        revoking one of several keys compares whole values. */}
                    <FingerprintText
                      value={fp}
                      className="settings-panel__fingerprint"
                      testId="rdp-trust-fingerprint"
                    />
                    <Tooltip content="Revoke this certificate">
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        icon={<MEANING_ICONS.clearData size={ICON_SIZE.sm} />}
                        onClick={() => handleForgetFingerprint(h.host, fp)}
                        errorToast={false}
                        aria-label={`Revoke certificate ${fp} for ${h.host}`}
                      />
                    </Tooltip>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
