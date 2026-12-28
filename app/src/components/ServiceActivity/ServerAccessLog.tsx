import { useMemo, useState, type ReactNode } from "react";
import { Copy, Trash2 } from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import {
  BreakableToken,
  Button,
  EmptyState,
  InlineStatus,
  SearchInput,
  toast,
} from "@/components/ui";
import { useEmbeddedServerActivity } from "@/hooks/useEmbeddedServerActivity";
import { formatBytes, formatServiceClock } from "@/utils/formatters";
import { t, tf } from "@/i18n/catalog";
import { itemMatchesQuery } from "@/hooks/useListFilter";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { AccessLogEntry, DetailedServerStats, TopEntry } from "@/types/embeddedServer";
import type { HostChoice } from "@/utils/hostChoice";
import { isAgentHost } from "@/utils/runLocation";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { failureGlyph } from "@/components/Sidebar/wordMark";
import { MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { deleteWithUndo, withoutHidden } from "@/utils/undoableDelete";
import { hiddenAccessLogEntries } from "@/store/hiddenWhileDeleting";
import { CurrentTransfers } from "./CurrentTransfers";
import "./ServerAccessLog.css";
import { noResultsLabel, searchPlaceholder } from "@/utils/searchHighlight";

/** The agent a server is hosted on, when it runs on one (#3453). */
export interface ActivityHostAgent {
  /** Display name of the agent. */
  name: string;
  /** Whether the agent serves the access log (`embeddedServerActivity`). */
  supportsActivity: boolean;
}

interface Props {
  serverId: string;
  /** Whether the server is running (the log is polled live only then). */
  live: boolean;
  /** Set when the server runs on a remote agent rather than this computer. */
  hostAgent?: ActivityHostAgent;
}

/**
 * The agent `runLocation` points at (#3453). An agent whose capabilities are
 * unknown (not connected) is not flagged unsupported.
 */
export function hostAgentFor(
  runLocation: HostChoice,
  agents: readonly Pick<RemoteAgentDefinition, "id" | "name" | "capabilities">[]
): ActivityHostAgent | undefined {
  if (!isAgentHost(runLocation)) return undefined;
  const agent = agents.find((a) => a.id === runLocation.agentId);
  return {
    name: agent?.name ?? "the agent",
    supportsActivity: agent?.capabilities
      ? agent.capabilities.embeddedServerActivity === true
      : true,
  };
}

/** What the panel says when there is nothing to read. */
export function unavailableMessage(
  live: boolean,
  hostAgent?: ActivityHostAgent
): {
  title: string;
  description: string;
} {
  if (hostAgent && !hostAgent.supportsActivity) {
    return {
      title: t("server.activity.unavailable"),
      description: tf("server.activity.oldAgent", { agent: hostAgent.name }),
    };
  }
  return live
    ? { title: t("server.activity.unavailable"), description: t("server.activity.noAnswer") }
    : { title: t("server.activity.notYet"), description: t("server.activity.appearsWhenRun") };
}

/** The visible, searchable fields of an access-log entry. */
function accessLogEntryFields(entry: AccessLogEntry): ReadonlyArray<string | null | undefined> {
  return [entry.client, entry.user, entry.method, entry.path, entry.status, entry.detail];
}

/**
 * Case- and diacritic-insensitive substring match of `query` against an entry's
 * visible fields, through the shared {@link itemMatchesQuery} (#4582).
 */
export function entryMatches(entry: AccessLogEntry, query: string): boolean {
  return itemMatchesQuery(entry, accessLogEntryFields, query.trim());
}

/** Render one entry as a tab-separated line for export. */
export function entryToTsv(entry: AccessLogEntry): string {
  return [
    entry.timestamp,
    entry.client ?? "",
    entry.user ?? "",
    entry.method,
    entry.path ?? "",
    entry.status,
    String(entry.bytes),
    entry.durationMs === undefined ? "" : String(entry.durationMs),
    entry.detail ?? "",
  ].join("\t");
}

const TSV_HEADER = "time\tclient\tuser\tmethod\tpath\tstatus\tbytes\tduration_ms\tdetail";

/** An entry's id in {@link hiddenAccessLogEntries}: seq is unique per server only. */
export function accessLogEntryId(serverId: string, seq: number): string {
  return `${serverId}:${seq}`;
}

function timeOf(timestamp: string): string {
  return formatServiceClock(timestamp) || timestamp;
}

function StatsGrid({ stats, dropped }: { stats: DetailedServerStats; dropped: number }) {
  const items: [string, string][] = [
    // Connections and bytes are the counters above it, for both kinds.
    ["Requests", String(stats.totalRequests)],
    ["Errors", String(stats.errors)],
  ];
  if (dropped > 0) items.push(["Dropped", String(dropped)]);
  return (
    <dl className="server-activity__stats">
      {items.map(([label, value]) => (
        <div key={label} className="server-activity__stat">
          <dt className="ui-section-label">{label}</dt>
          <dd data-testid={`server-activity-stat-${label.toLowerCase()}`}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function TopList({ title, items }: { title: string; items: TopEntry[] }) {
  if (items.length === 0) return null;
  return (
    <div className="server-activity__top">
      <span className="ui-section-label server-activity__heading">{title}</span>
      <ul>
        {items.map((item) => (
          <li key={item.key}>
            <span className="server-activity__mono">{item.key}</span>
            <span className="server-activity__count">{item.count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The access log of a file server in its Activity (#6028, slice 9): who is
 * downloading now, requests and errors, top paths and clients, and a filterable,
 * clearable list of requests.
 */
export function ServerAccessLog({ serverId, live, hostAgent }: Props) {
  const { view, available, error, clear, retry } = useEmbeddedServerActivity(serverId, live);
  const [filter, setFilter] = useState("");
  const hiddenIds = hiddenAccessLogEntries((s) => s.ids);

  // The requests not inside a Clear's Undo window (#9822).
  const shown = useMemo(
    () => withoutHidden(view.entries, hiddenIds, (e) => accessLogEntryId(serverId, e.seq)),
    [view.entries, hiddenIds, serverId]
  );
  const visible = useMemo(
    () =>
      shown
        .filter((e) => entryMatches(e, filter))
        .slice()
        .reverse(),
    [shown, filter]
  );

  const handleCopy = async () => {
    const text = [TSV_HEADER, ...visible.map(entryToTsv)].join("\n");
    try {
      await writeClipboard(text);
      // toast-policy: no-in-place-surface — the entries are on the clipboard
      toast.success(`Copied ${visible.length} requests`);
    } catch (err) {
      toast.failure({ title: "Couldn't copy the requests", reason: err });
    }
  };

  // Clear goes through the one delete-with-Undo flow (#9822, as #9687): the
  // requests go at once and come back on Undo; the log is cleared only once
  // the Undo window ends, and only up to the newest request shown now, so one
  // that arrives during the window stays (#9830). A failed clear shows them
  // again and says why.
  const handleClear = () => {
    const ids = shown.map((e) => accessLogEntryId(serverId, e.seq));
    const upToSeq = Math.max(...shown.map((e) => e.seq));
    const deferred = deleteWithUndo({
      hidden: hiddenAccessLogEntries,
      id: ids,
      commit: () => clear(upToSeq),
      message: t("server.activity.cleared"),
      failureTitle: t("server.activity.clear.failed"),
      alreadyDeleted: t("server.activity.clear.already"),
      testId: `server-activity-clear-undo-${serverId}`,
    });
    // Once cleared, the requests are gone from the log: nothing is left to hide.
    deferred.promise.then(
      () => ids.forEach((id) => hiddenAccessLogEntries.getState().show(id)),
      () => {}
    );
  };

  const panel = (content: ReactNode) => (
    <div
      className="server-activity"
      data-testid={`server-activity-${serverId}`}
      // Not a control: it keeps clicks inside the panel from reaching the row.
      role="presentation"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {content}
    </div>
  );
  const retryButton = (
    <Button
      variant="secondary"
      size="sm"
      onClick={retry}
      data-testid={`server-activity-retry-${serverId}`}
    >
      {t("service.action.retry")}
    </Button>
  );

  const { stats } = view;
  if (!available) {
    const message = unavailableMessage(live, hostAgent);
    const helps = live && (!hostAgent || hostAgent.supportsActivity);
    return panel(
      <EmptyState
        title={message.title}
        description={message.description}
        action={helps ? retryButton : undefined}
      />
    );
  }
  if (!stats && error) {
    return panel(
      <EmptyState
        announce
        title={t("server.activity.unavailable")}
        description={error}
        action={retryButton}
      />
    );
  }
  if (stats && stats.totalRequests === 0 && stats.totalConnections === 0) {
    return panel(
      <EmptyState
        title={t("server.activity.nobody")}
        description={t("server.activity.nobody.hint")}
        data-testid={`server-activity-empty-${serverId}`}
      />
    );
  }

  return panel(
    <>
      {stats && <CurrentTransfers serverId={serverId} transfers={stats.currentTransfers} />}
      {stats && <StatsGrid stats={stats} dropped={view.dropped} />}
      {stats && <TopList title="Top paths" items={stats.topPaths} />}
      {stats && <TopList title="Top clients" items={stats.topClients} />}
      <div className="server-activity__toolbar">
        <SearchInput
          size="sm"
          value={filter}
          onValueChange={setFilter}
          placeholder={searchPlaceholder("requests")}
          aria-label={searchPlaceholder("requests")}
          data-testid={`server-activity-filter-${serverId}`}
        />
        <Button
          variant="ghost"
          size="xs"
          icon={<Copy size={ICON_SIZE.xs} />}
          disabled={visible.length === 0}
          aria-label={t("server.activity.copy.label")}
          onClick={handleCopy}
          data-testid={`server-activity-copy-${serverId}`}
        >
          {t("server.activity.copy")}
        </Button>
        <Button
          variant="ghost"
          size="xs"
          icon={<Trash2 size={ICON_SIZE.xs} />}
          disabled={shown.length === 0}
          aria-label={t("server.activity.clear.label")}
          onClick={handleClear}
          data-testid={`server-activity-clear-${serverId}`}
        >
          {t("server.activity.clear")}
        </Button>
      </div>
      {error && (
        <InlineStatus kind="error" message={error} testId={`server-activity-error-${serverId}`} />
      )}
      {visible.length === 0 ? (
        <EmptyState
          announce={shown.length > 0}
          title={shown.length === 0 ? "No requests yet" : noResultsLabel("requests", filter)}
          data-testid={`server-activity-empty-${serverId}`}
        />
      ) : (
        <ol className="server-activity__log" aria-label="Requests">
          {visible.map((e) => (
            <li
              key={e.seq}
              className={
                e.success
                  ? "server-activity__row"
                  : "server-activity__row server-activity__row--error"
              }
              data-testid={`server-activity-row-${e.seq}`}
            >
              <span className="server-activity__time">{timeOf(e.timestamp)}</span>
              <span className="server-activity__mono">
                {e.method} {e.path ?? ""}
              </span>
              {/* A failure differs by its glyph and word, not its colour alone (#9822). */}
              <span className="server-activity__status">
                {!e.success && failureGlyph(MEANING_TONE_CLASS.failure)}
                {!e.success && (
                  <span className="ui-visually-hidden">{t("server.activity.failed")} </span>
                )}
                {e.status}
              </span>
              <span className="server-activity__meta">
                {[
                  e.client,
                  e.user,
                  formatBytes(e.bytes),
                  e.durationMs === undefined ? "" : `${e.durationMs} ms`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {/* Why it failed, readable without hovering (#9822). */}
              {!e.success && e.detail && (
                <span
                  className="server-activity__detail"
                  data-testid={`server-activity-detail-${e.seq}`}
                >
                  <BreakableToken text={e.detail} />
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
