import { useState, useEffect, useCallback } from "react";
import { sshTrustList, sshTrustForget, type SshTrustedHost } from "@/services/api";
import { Button, Tooltip, EmptyState, FingerprintText, SearchInput, toast } from "@/components/ui";
import { useListFilter, type ListFilterFields } from "@/hooks/useListFilter";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { formatCalendarDate } from "@/utils/formatters";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { CLEAR_ACTION_LABELS } from "./clearActionLabels";
import { ClearDataButton } from "./ClearDataButton";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { noResultsLabel, searchPlaceholder } from "@/utils/searchHighlight";
interface SshTrustSettingsProps {
  visibleFields?: Set<string>;
}

/** Above this many hosts the list gets a filter field (#6968). */
export const SSH_TRUST_FILTER_THRESHOLD = 8;

/** The key type and the date a remembered key was trusted, when recorded. */
function keyDetails(host: SshTrustedHost, fingerprint: string) {
  // `keys` is absent from an older backend; the list still renders.
  return host.keys?.find((k) => k.fingerprint === fingerprint);
}

/** One line of key details, e.g. "ssh-ed25519 · trusted on Dec 8, 2026". */
export function trustedKeyDetailText(
  keyType: string | null | undefined,
  addedAt: string | null | undefined
): string {
  const date = formatCalendarDate(addedAt);
  return [keyType ?? "", date ? `trusted on ${date}` : ""].filter(Boolean).join(" · ");
}

/** A host matches the filter on its name, a fingerprint or a key type. */
const hostFields: ListFilterFields<SshTrustedHost> = (h) => [
  h.host,
  ...h.fingerprints,
  ...(h.keys ?? []).map((k) => k.key_type),
];

/**
 * Settings section to review and revoke remembered SSH host-key trust (#1968).
 * Lists each host trusted via the interactive host-key trust prompt (#1959) and
 * lets the user forget a single fingerprint or a whole host, so the next connect
 * to that host prompts again. The SSH analogue of {@link RdpTrustSettings}.
 */
export function SshTrustSettings({ visibleFields }: SshTrustSettingsProps) {
  const [hosts, setHosts] = useState<SshTrustedHost[]>([]);
  const [loading, setLoading] = useState(true);
  const { query, setQuery, filtered } = useListFilter(hosts, hostFields);
  const showFilter = hosts.length > SSH_TRUST_FILTER_THRESHOLD;
  const shown = showFilter ? filtered : hosts;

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
          Hosts whose SSH host key you chose to trust (“Accept for host”) are remembered here.
          Revoke a single fingerprint or forget a host to be prompted again on the next connect.
        </p>
        <p className="settings-panel__description" data-testid="ssh-trust-known-hosts-note">
          Hosts in your <code>~/.ssh/known_hosts</code> are trusted too and are managed there, so
          they connect without a prompt and are not listed here. Replacing a changed key here does
          not edit that file, so plain <code>ssh</code> may still warn about the host.
        </p>

        {showFilter && (
          <SearchInput
            size="sm"
            className="settings-panel__trust-filter"
            placeholder={searchPlaceholder("remembered hosts")}
            aria-label={searchPlaceholder("remembered hosts")}
            value={query}
            onValueChange={setQuery}
            clearLabel="Clear host filter"
            data-testid="ssh-trust-filter"
          />
        )}

        {loading ? (
          <EmptyState variant="panel" loading />
        ) : hosts.length === 0 ? (
          <EmptyState
            variant="panel"
            title="No remembered SSH host keys."
            description="Hosts in ~/.ssh/known_hosts are trusted without being listed here."
            data-testid="ssh-trust-empty"
          />
        ) : shown.length === 0 ? (
          <EmptyState
            variant="panel"
            announce
            title={noResultsLabel("remembered hosts", query)}
            data-testid="ssh-trust-no-match"
          />
        ) : (
          shown.map((h) => (
            <div key={h.host} className="settings-panel__field" data-testid="ssh-trust-host">
              <div className="settings-panel__section-header">
                <h4 className="settings-panel__subsection-title">{h.host}</h4>
                <ClearDataButton
                  onClick={() => handleForgetHost(h.host)}
                  errorToast={false}
                  aria-label={`Forget all remembered host keys for ${h.host}`}
                >
                  {CLEAR_ACTION_LABELS.forgetHost}
                </ClearDataButton>
              </div>
              <ul className="settings-panel__file-list">
                {h.fingerprints.map((fp) => {
                  const key = keyDetails(h, fp);
                  const detail = trustedKeyDetailText(key?.key_type, key?.added_at);
                  return (
                    <li key={fp} className="settings-panel__file-item settings-panel__trust-item">
                      <div className="settings-panel__trust-key">
                        {/* The full fingerprint, never ellipsized (#6704): a user
                          revoking one of several keys compares whole values. */}
                        <FingerprintText
                          value={fp}
                          className="settings-panel__fingerprint"
                          testId="ssh-trust-fingerprint"
                        />
                        {detail && (
                          <span
                            className="settings-panel__trust-key-detail"
                            data-testid="ssh-trust-key-detail"
                          >
                            {detail}
                          </span>
                        )}
                      </div>
                      <Tooltip content="Revoke this host key">
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          icon={<MEANING_ICONS.clearData size={ICON_SIZE.sm} />}
                          onClick={() => handleForgetFingerprint(h.host, fp)}
                          errorToast={false}
                          aria-label={`Revoke host key ${fp} for ${h.host}`}
                        />
                      </Tooltip>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
