import { useState, useEffect, useCallback } from "react";
import { Trash2 } from "lucide-react";
import { sshTrustList, sshTrustForget, type SshTrustedHost } from "@/services/api";
import { Button, Tooltip, EmptyState, FingerprintText, toast } from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface SshTrustSettingsProps {
  visibleFields?: Set<string>;
}

/**
 * Settings section to review and revoke remembered SSH host-key trust (#1968).
 * Lists each host trusted via the interactive host-key trust prompt (#1959) and
 * lets the user forget a single fingerprint or a whole host, so the next connect
 * to that host prompts again. The SSH analogue of {@link RdpTrustSettings}.
 */
export function SshTrustSettings({ visibleFields }: SshTrustSettingsProps) {
  const [hosts, setHosts] = useState<SshTrustedHost[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      setHosts(await sshTrustList());
    } catch (err) {
      const message = errorMessage(err);
      frontendLog("ssh_trust_settings", `failed to load trust store: ${message}`);
      toast.failure({ title: `Couldn't load remembered SSH host keys`, reason: message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleForgetFingerprint = useCallback(async (host: string, fingerprint: string) => {
    try {
      await sshTrustForget(host, fingerprint);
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
      toast.failure({ title: `Couldn't revoke host key`, reason: message });
      throw err; // keep the async Button in its error path (no success flash)
    }
  }, []);

  const handleForgetHost = useCallback(async (host: string) => {
    try {
      await sshTrustForget(host);
      setHosts((prev) => prev.filter((h) => h.host !== host));
    } catch (err) {
      const message = errorMessage(err);
      toast.failure({ title: `Couldn't forget host`, reason: message });
      throw err; // keep the async Button in its error path (no success flash)
    }
  }, []);

  if (visibleFields && !visibleFields.has("sshTrustedHostKeys")) return null;

  return (
    <div className="settings-panel__category">
      <div className="settings-panel__section" data-testid="settings-ssh-trust">
        <SettingsSectionHeading>Remembered SSH host keys</SettingsSectionHeading>
        <p className="settings-panel__description">
          Hosts whose SSH host key you chose to trust ("Accept for host") are remembered here.
          Revoke a single fingerprint or forget a host to be prompted again on the next connect.
        </p>

        {loading ? (
          <EmptyState variant="panel" loading />
        ) : hosts.length === 0 ? (
          <EmptyState
            variant="panel"
            title="No remembered SSH host keys."
            data-testid="ssh-trust-empty"
          />
        ) : (
          hosts.map((h) => (
            <div key={h.host} className="settings-panel__field" data-testid="ssh-trust-host">
              <div className="settings-panel__section-header">
                <h4 className="settings-panel__subsection-title">{h.host}</h4>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => handleForgetHost(h.host)}
                  errorToast={false}
                  aria-label={`Forget all remembered host keys for ${h.host}`}
                >
                  Forget host
                </Button>
              </div>
              <ul className="settings-panel__file-list">
                {h.fingerprints.map((fp) => (
                  <li key={fp} className="settings-panel__file-item settings-panel__trust-item">
                    {/* The full fingerprint, never ellipsized (#6704): a user
                        revoking one of several keys compares whole values. */}
                    <FingerprintText
                      value={fp}
                      className="settings-panel__fingerprint"
                      testId="ssh-trust-fingerprint"
                    />
                    <Tooltip content="Revoke this host key">
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        icon={<Trash2 size={ICON_SIZE.sm} />}
                        onClick={() => handleForgetFingerprint(h.host, fp)}
                        errorToast={false}
                        aria-label={`Revoke host key ${fp} for ${h.host}`}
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
