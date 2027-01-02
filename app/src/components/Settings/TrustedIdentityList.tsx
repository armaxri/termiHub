import { useState, useEffect, useCallback, type ReactNode } from "react";
import {
  Button,
  Tooltip,
  EmptyState,
  ListEmptyState,
  FingerprintText,
  FingerprintCopyButton,
  SearchInput,
  toast,
  ListRow,
} from "@/components/ui";
import { FingerprintGlyph } from "@/components/ui/FingerprintGlyph";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useListFilter, type ListFilterFields } from "@/hooks/useListFilter";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { noResultsLabel, searchPlaceholder } from "@/utils/searchHighlight";
import { showUndoToast } from "@/utils/undoableDelete";
import { CLEAR_ACTION_LABELS } from "./clearActionLabels";
import { ClearDataButton } from "./ClearDataButton";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { settingAnchorProps } from "./settingsAnchors";

/** Above this many hosts a trust list gets a filter field (#6968, #8648). */
export const TRUST_LIST_FILTER_THRESHOLD = 8;

/** One remembered host as every trust store lists it. */
export interface TrustedIdentityHost {
  /** Host key (`host:port`) as stored in the trust store. */
  host: string;
  /** The fingerprints trusted for this host. */
  fingerprints: string[];
}

/** The words a trust list uses; SSH says "host key", RDP "certificate". */
export interface TrustedIdentityListCopy {
  /** Section heading, e.g. "Remembered SSH host keys". */
  heading: string;
  /** The paragraph under the heading. */
  description: ReactNode;
  /** An optional second note under the description. */
  note?: ReactNode;
  /** Empty-state title, "No remembered <things> yet". */
  emptyTitle: string;
  /** The empty state's one sentence on how entries get here. */
  emptyHint: string;
  /** What one remembered item is called, e.g. "host key" or "certificate". */
  itemNoun: string;
  /** Log tag and toast subject for a failed load, e.g. "remembered SSH host keys". */
  listNoun: string;
  /** Log category for a failed load. */
  logCategory: string;
}

/** The `data-testid`s of one trust list (literals at each call site). */
export interface TrustedIdentityListTestIds {
  sectionTestId: string;
  noteTestId?: string;
  filterTestId: string;
  emptyTestId: string;
  noMatchTestId: string;
  hostTestId: string;
  fingerprintTestId: string;
  glyphTestId: string;
  detailTestId: string;
  /** The fingerprint's copy button (#10126). */
  copyTestId: string;
  /** The Undo toast after a forget (#10126). */
  forgetToastTestId: string;
}

/** Props for {@link TrustedIdentityList}. */
export interface TrustedIdentityListProps<H extends TrustedIdentityHost> {
  /** Lists the remembered hosts. */
  list: () => Promise<H[]>;
  /** Forgets one fingerprint of a host, or the whole host without one. */
  forget: (host: string, fingerprint?: string) => Promise<unknown>;
  /**
   * Puts forgotten `fingerprints` of `host` back, with the details `host` was
   * listed with (key type or subject, trusted-on date): the Undo (#10126).
   */
  restore: (host: H, fingerprints: string[]) => Promise<unknown>;
  /** The detail line under a fingerprint (key type, trusted-on date), if recorded. */
  keyDetail?: (host: H, fingerprint: string) => string | undefined;
  copy: TrustedIdentityListCopy;
  testIds: TrustedIdentityListTestIds;
  /** The list's `data-settings-anchor` (#8736), e.g. `settingAnchor("sshTrustedHostKeys")`. */
  anchor: string;
}

/**
 * The one list of remembered identities on Settings ▸ Trusted hosts (#8648),
 * used by both the SSH host keys and the RDP certificates, so the two look and
 * behave the same. Per host: a header with "Forget host", then one row per
 * fingerprint with the block glyph and the full fingerprint the trust prompts
 * show (#5862, #6699), an optional detail line, a copy button and a forget
 * button. Forgetting only makes the next connect ask again; it never refuses a
 * key (#10126), and it offers Undo in the shared undo toast. Above
 * {@link TRUST_LIST_FILTER_THRESHOLD} hosts a filter field matches on the host,
 * a fingerprint and the detail line (so on the SSH key type).
 */
export function TrustedIdentityList<H extends TrustedIdentityHost>({
  list,
  forget,
  restore,
  keyDetail,
  copy,
  testIds,
  anchor,
}: TrustedIdentityListProps<H>) {
  const [hosts, setHosts] = useState<H[]>([]);
  const [loading, setLoading] = useState(true);

  const hostFields = useCallback<ListFilterFields<H>>(
    (h) => [h.host, ...h.fingerprints, ...h.fingerprints.map((fp) => keyDetail?.(h, fp) ?? "")],
    [keyDetail]
  );
  const { query, setQuery, filtered } = useListFilter(hosts, hostFields);
  const showFilter = hosts.length > TRUST_LIST_FILTER_THRESHOLD;
  const shown = showFilter ? filtered : hosts;
  const { listNoun, logCategory, itemNoun } = copy;

  const load = useCallback(async () => {
    try {
      setHosts(await list());
    } catch (err) {
      const message = errorMessage(err);
      frontendLog(logCategory, `failed to load trust store: ${message}`);
      toast.failure({ title: `Couldn't load ${listNoun}`, reason: message });
    } finally {
      setLoading(false);
    }
  }, [list, listNoun, logCategory]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * The Undo toast after a forget (#10126): no confirm first, like the app's
   * other deletes. Undo puts the exact fingerprints back, with their details,
   * and reloads the list from the store.
   */
  const offerUndo = useCallback(
    (snapshot: H, fingerprints: string[]) => {
      const what = fingerprints.length > 1 ? `${itemNoun}s` : itemNoun;
      showUndoToast(`Forgot the ${what} of ${snapshot.host}`, {
        testId: testIds.forgetToastTestId,
        onUndo: () => {
          void (async () => {
            try {
              await restore(snapshot, fingerprints);
            } catch (err) {
              toast.failure({
                title: `Couldn't restore the ${what} of ${snapshot.host}`,
                reason: errorMessage(err),
              });
            }
            await load();
          })();
        },
      });
    },
    [itemNoun, load, restore, testIds.forgetToastTestId]
  );

  const handleForgetFingerprint = useCallback(
    async (snapshot: H, fingerprint: string) => {
      const host = snapshot.host;
      try {
        await forget(host, fingerprint);
        // Drop the fingerprint locally, and the host once its last one is gone —
        // matching the backends, which remove an emptied host so it re-prompts.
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
        toast.failure({ title: `Couldn't forget ${itemNoun}`, reason: errorMessage(err) });
        throw err; // keep the async Button in its error path (no success flash)
      }
      offerUndo(snapshot, [fingerprint]);
    },
    [forget, itemNoun, offerUndo]
  );

  const handleForgetHost = useCallback(
    async (snapshot: H) => {
      const host = snapshot.host;
      try {
        await forget(host);
        setHosts((prev) => prev.filter((h) => h.host !== host));
      } catch (err) {
        toast.failure({ title: `Couldn't forget host`, reason: errorMessage(err) });
        throw err; // keep the async Button in its error path (no success flash)
      }
      offerUndo(snapshot, snapshot.fingerprints);
    },
    [forget, offerUndo]
  );

  return (
    <div className="settings-panel__category">
      <div
        {...settingAnchorProps(anchor)}
        className="settings-panel__section"
        data-testid={testIds.sectionTestId}
      >
        <SettingsSectionHeading>{copy.heading}</SettingsSectionHeading>
        <p className="settings-panel__description">{copy.description}</p>
        {copy.note && (
          <p className="settings-panel__description" data-testid={testIds.noteTestId}>
            {copy.note}
          </p>
        )}

        {showFilter && (
          <SearchInput
            size="sm"
            className="settings-panel__trust-filter"
            placeholder={searchPlaceholder("remembered hosts")}
            aria-label={searchPlaceholder("remembered hosts")}
            value={query}
            onValueChange={setQuery}
            clearLabel="Clear host filter"
            data-testid={testIds.filterTestId}
          />
        )}

        {loading ? (
          <EmptyState variant="panel" loading />
        ) : hosts.length === 0 ? (
          <ListEmptyState
            title={copy.emptyTitle}
            hint={copy.emptyHint}
            data-testid={testIds.emptyTestId}
          />
        ) : shown.length === 0 ? (
          <EmptyState
            variant="panel"
            announce
            title={noResultsLabel("remembered hosts", query)}
            data-testid={testIds.noMatchTestId}
          />
        ) : (
          shown.map((h) => (
            <div key={h.host} className="settings-panel__field" data-testid={testIds.hostTestId}>
              <div className="settings-panel__section-header">
                <h4 className="settings-panel__subsection-title">{h.host}</h4>
                <ClearDataButton
                  onClick={() => handleForgetHost(h)}
                  errorToast={false}
                  aria-label={`Forget all remembered ${itemNoun}s for ${h.host}`}
                >
                  {CLEAR_ACTION_LABELS.forgetHost}
                </ClearDataButton>
              </div>
              <ul className="settings-panel__file-list">
                {h.fingerprints.map((fp) => {
                  const detail = keyDetail?.(h, fp);
                  return (
                    <ListRow key={fp} className="settings-panel__trust-item">
                      {/* The same glyph the trust prompt drew beside this key
                          (#5862, #6699), so the user recognises it here. */}
                      <FingerprintGlyph value={fp} testId={testIds.glyphTestId} />
                      <div className="settings-panel__trust-key">
                        {/* The full fingerprint, never ellipsized (#6704): a user
                          forgetting one of several keys compares whole values. */}
                        <FingerprintText
                          value={fp}
                          className="settings-panel__fingerprint"
                          testId={testIds.fingerprintTestId}
                        />
                        {detail && (
                          <span
                            className="settings-panel__trust-key-detail"
                            data-testid={testIds.detailTestId}
                          >
                            {detail}
                          </span>
                        )}
                      </div>
                      {/* The same copy button as the trust prompt's (#10126),
                          so the key can be sent to an administrator. */}
                      <FingerprintCopyButton
                        value={fp}
                        noun="fingerprint"
                        ariaLabel={`Copy fingerprint ${fp} for ${h.host}`}
                        className="settings-panel__trust-copy"
                        testId={testIds.copyTestId}
                      />
                      {/* "Forget", never "Revoke": elsewhere a revoked key is
                          refused, while this only asks again (#10126). */}
                      <Tooltip content={`Forget this ${itemNoun}`}>
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          icon={<MEANING_ICONS.clearData size={ICON_SIZE.sm} />}
                          onClick={() => handleForgetFingerprint(h, fp)}
                          errorToast={false}
                          aria-label={`Forget ${itemNoun} ${fp} for ${h.host}`}
                        />
                      </Tooltip>
                    </ListRow>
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
