import { useState, useCallback, useRef } from "react";
import { Play } from "lucide-react";
import { ExportIcon } from "@/components/ui/transferIcons";
import { Button, Callout, EmptyState, Field, Input, Select, StopIcon } from "@/components/ui";
import { NetworkToolError } from "./NetworkToolError";
import { dnsRecordsTable, dnsRecordsToCsv, exportNetworkResults } from "./exportResults";
import { NetworkToolHistory } from "./NetworkToolHistory";
import { CopyResultsButton } from "./CopyResultsButton";
import { resultsToText, rowCopies } from "./copyResults";
import { paramString, recordToolRun, useRerunAfterUpdate } from "./runHistory";
import { networkDnsLookup } from "@/services/networkApi";
import type {
  DiagnosticStatus,
  DnsRecord,
  DnsRecordType,
  DnsResult,
  NetworkToolRun,
} from "@/types/network";
import { DiagnosticResultsTable, type ResultColumn } from "./DiagnosticResultsTable";
import { BreakableHost } from "./BreakableHost";
import { useReportNetworkRunState } from "./networkToolRunState";
import { useReportNetworkRun, useTabRunLocation } from "./networkToolTab";
import { useRunLocationReady } from "./useRunLocationReady";
import { validateHost } from "@/utils/fieldValidation";
import { isIpAddress } from "@/utils/quickConnect";
import { dnsRecordRowActions } from "@/utils/networkToolActions";
import { useAutofocusSelect } from "@/hooks/useAutofocusSelect";
import { errorMessage } from "@/utils/errorMessage";
import { parseBackendError } from "@/utils/backendErrorCode";
import { frontendLog } from "@/utils/frontendLog";
import { clock } from "@/utils/clock";
import { countOf } from "@/utils/joinWords";
import { stoppedText } from "./runProgress";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { NetworkPanelHeader } from "./NetworkPanelHeader";
import { useEditedFieldError } from "./useEditedFieldError";
const RECORD_TYPES: DnsRecordType[] = [
  "A",
  "AAAA",
  "MX",
  "CNAME",
  "NS",
  "TXT",
  "SRV",
  "SOA",
  "PTR",
  "ANY",
];

/** Record-type dropdown options (value === label), derived once. */
const RECORD_TYPE_OPTIONS = RECORD_TYPES.map((t) => ({ value: t, label: t }));

/** What a finished lookup asked: the input, its type and the name sent (#9343). */
interface AskedQuery {
  hostname: string;
  recordType: DnsRecordType;
  /** The reverse name asked for a PTR lookup of an IP; null when asked as typed. */
  queryName: string | null;
}

/**
 * Whether `asked` put an IP address to a type other than PTR (#9343): an
 * address asked for an address. Its next step is "Try PTR".
 */
function isIpNotPtr(asked: AskedQuery | null): boolean {
  return !!asked && asked.recordType !== "PTR" && isIpAddress(asked.hostname.trim());
}

/**
 * The record types an empty answer offers to try next (#8815): A, AAAA and
 * ANY, without the one just asked for — at most two. An IP address asked for
 * another type is offered PTR instead (#9343).
 */
function alternativeRecordTypes(asked: AskedQuery): DnsRecordType[] {
  if (isIpNotPtr(asked)) return ["PTR"];
  const candidates: DnsRecordType[] = ["A", "AAAA", "ANY"];
  return candidates.filter((t) => t !== asked.recordType).slice(0, 2);
}

/** "8.8.8.8", or "8.8.8.8 (8.8.8.8.in-addr.arpa)" when a reverse name was asked (#9343). */
function askedLabel(asked: AskedQuery): string {
  return asked.queryName
    ? `${asked.hostname} (${asked.queryName.replace(/\.$/, "")})`
    : asked.hostname;
}

/** "3 AAAA records", "1 MX record" (#8815). */
function recordCount(count: number, recordType?: DnsRecordType): string {
  return countOf(count, recordType ? `${recordType} record` : "record");
}

/** Bound a hung resolver so the lookup can never hang the panel indefinitely. */
const DNS_TIMEOUT_MS = 10_000;

interface DnsLookupPanelProps {
  prefillHost?: string;
}

/** DNS Lookup diagnostic tab content. */
export function DnsLookupPanel({ prefillHost }: DnsLookupPanelProps) {
  const [hostname, setHostname] = useState(prefillHost ?? "");
  const reportRun = useReportNetworkRun();
  // The tab's own run location (#6878); a plain tab follows "Run on".
  const runLocation = useTabRunLocation();
  const [recordType, setRecordType] = useState<DnsRecordType>("A");
  const [server, setServer] = useState("");
  const [records, setRecords] = useState<DnsRecord[]>([]);
  const [queryMs, setQueryMs] = useState<number | null>(null);
  // What the shown records answer, for the copied summary (#7087).
  const [answered, setAnswered] = useState<string | null>(null);
  // The question an empty answer (NODATA, #8815) was for: the name exists but
  // has no record of that type. Null unless the last lookup came back empty.
  const [emptyFor, setEmptyFor] = useState<AskedQuery | null>(null);
  // What the last finished or failed lookup asked (#9343); null while idle.
  const [lastAsked, setLastAsked] = useState<AskedQuery | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The failure's machine slug (#6846), read with `error`.
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [status, setStatus] = useState<DiagnosticStatus>("idle");
  const running = status === "running";
  // The tab shows whether the lookup is going, done or failed (#7088).
  useReportNetworkRunState(status);

  const hostnameRef = useAutofocusSelect<HTMLInputElement>();

  // Rejects the in-flight lookup when the user cancels; null while idle.
  const cancelRef = useRef<(() => void) | null>(null);

  const hostnameError = validateHost(hostname, "Hostname or IP");
  // Shown only once the user edits the field, never on a fresh or restored tab (#8113).
  const { shown: hostnameShown, markEdited: markHostnameEdited } =
    useEditedFieldError(hostnameError);
  // Where it runs must be able to take the run (#8337).
  const runPlace = useRunLocationReady("dns-lookup");

  const handleRun = useCallback(async () => {
    if (!hostname.trim() || !runPlace.ready) return;
    reportRun(hostname, recordType);
    setRecords([]);
    setQueryMs(null);
    setError(null);
    setEmptyFor(null);
    setLastAsked(null);
    setStatus("running");
    const startedAt = new Date().toISOString();
    const params = { hostname, recordType, server: server.trim() };
    let canceled = false;

    try {
      // Race the lookup against a bounded timeout and a user Cancel so a hung
      // resolver can never leave the panel spinning forever.
      const result = await new Promise<DnsResult>((resolve, reject) => {
        const timer = clock.setTimeout(() => {
          cancelRef.current = null;
          reject(new Error(`DNS lookup timed out after ${DNS_TIMEOUT_MS / 1000}s`));
        }, DNS_TIMEOUT_MS);
        cancelRef.current = () => {
          canceled = true;
          clock.clearTimeout(timer);
          cancelRef.current = null;
          reject(new Error("DNS lookup canceled"));
        };
        networkDnsLookup(hostname, recordType, server.trim() || undefined, runLocation)
          .then((r) => {
            clock.clearTimeout(timer);
            cancelRef.current = null;
            resolve(r);
          })
          .catch((e) => {
            clock.clearTimeout(timer);
            cancelRef.current = null;
            reject(e instanceof Error ? e : new Error(errorMessage(e)));
          });
      });
      const asked: AskedQuery = { hostname, recordType, queryName: result.queryName ?? null };
      setRecords(result.records);
      setLastAsked(asked);
      setEmptyFor(result.records.length === 0 ? asked : null);
      setStatus("completed");
      setQueryMs(result.queryMs);
      const question = asked.queryName
        ? `PTR for ${askedLabel(asked)}`
        : `${hostname} (${recordType})`;
      setAnswered(`DNS lookup ${question} · DNS server: ${params.server || "system default"}`);
      void recordToolRun({
        tool: "dns-lookup",
        status: "completed",
        startedAt,
        params,
        runLocation,
        summary: `${recordCount(result.records.length, recordType)} in ${result.queryMs}ms`,
        table: dnsRecordsTable(result.records),
      });
    } catch (err) {
      if (canceled) {
        // The user stopped it: a neutral stopped line, never a failure notice
        // (#9810). The tab's run mark shows Stopped.
        setStatus("canceled");
        void recordToolRun({
          tool: "dns-lookup",
          status: "canceled",
          startedAt,
          params,
          runLocation,
          summary: stoppedText("Lookup"),
        });
        return;
      }
      const failure = parseBackendError(err);
      setError(failure.message);
      setErrorCode(failure.code ?? null);
      setLastAsked({ hostname, recordType, queryName: null });
      setStatus("error");
      void recordToolRun({
        tool: "dns-lookup",
        status: "error",
        startedAt,
        params,
        runLocation,
        summary: "Lookup failed",
        error: errorMessage(err),
      });
      frontendLog("dns_lookup", `DNS lookup failed: ${errorMessage(err)}`);
      throw err; // keep the async Button in its error path (no false success flash)
    }
  }, [hostname, recordType, server, reportRun, runLocation, runPlace.ready]);

  const requestRerun = useRerunAfterUpdate(handleRun);
  const handleRerun = useCallback(
    (past: NetworkToolRun) => {
      setHostname(paramString(past, "hostname"));
      const type = paramString(past, "recordType") as DnsRecordType;
      setRecordType(RECORD_TYPES.includes(type) ? type : "A");
      setServer(paramString(past, "server"));
      requestRerun();
    },
    [requestRerun]
  );

  // An empty answer's "Try A" (#8815): ask the same name for another type.
  const handleTryType = useCallback(
    (type: DnsRecordType) => {
      setRecordType(type);
      requestRerun();
    },
    [requestRerun]
  );

  /** A "Try <type>" next step: ask the same name for `type`. */
  const tryButton = (type: DnsRecordType) => (
    <Button
      key={type}
      variant="secondary"
      size="sm"
      disabled={running}
      onClick={() => handleTryType(type)}
      data-testid={`dns-try-${type.toLowerCase()}`}
    >
      {`Try ${type}`}
    </Button>
  );

  const handleCancel = useCallback(() => {
    cancelRef.current?.();
  }, []);

  const handleExport = useCallback(async () => {
    await exportNetworkResults(`dns-${hostname || "results"}`, dnsRecordsToCsv(records));
  }, [hostname, records]);

  const columns: ResultColumn[] = [
    { key: "recordType", label: "Type", fit: "nowrap" },
    { key: "name", label: "Name", fit: "wrap" },
    { key: "value", label: "Value", fit: "wrap" },
    { key: "ttl", label: "TTL", fit: "nowrap" },
  ];

  const footer =
    queryMs != null
      ? `Query time: ${queryMs}ms · ${recordCount(records.length)} found`
      : status === "canceled"
        ? stoppedText("Lookup")
        : running
          ? "Looking up…"
          : null;
  const recordsTable = dnsRecordsTable(records);
  const copyText = () => resultsToText([answered, footer], recordsTable);

  const formattedRows = records.map((r) => ({
    recordType: r.recordType,
    name: <BreakableHost text={r.name} />,
    value: <BreakableHost text={r.value} />,
    ttl: `${r.ttl}s`,
  }));

  return (
    <form className="network-panel" data-testid="dns-lookup-panel">
      <NetworkPanelHeader title="DNS lookup" />

      <div className="network-panel__form">
        <Field
          className="network-panel__field"
          label="Hostname or IP"
          htmlFor="dns-hostname"
          hint={recordType === "PTR" ? "Enter an IP address to find its name." : undefined}
          error={hostnameShown ?? undefined}
        >
          <Input
            ref={hostnameRef}
            id="dns-hostname"
            value={hostname}
            onChange={(e) => {
              setHostname(e.target.value);
              markHostnameEdited();
            }}
            placeholder="example.com"
            error={!!hostnameShown}
            data-testid="dns-hostname"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Type"
          htmlFor="dns-record-type"
        >
          <Select
            value={recordType}
            onChange={(value) => setRecordType(value as DnsRecordType)}
            options={RECORD_TYPE_OPTIONS}
            aria-label="Record type"
            data-testid="dns-record-type"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="DNS server"
          htmlFor="dns-server"
          hint="e.g. 8.8.8.8"
        >
          <Input
            id="dns-server"
            value={server}
            onChange={(e) => setServer(e.target.value)}
            placeholder="System default"
            data-testid="dns-server"
          />
        </Field>
        <div className="network-panel__actions network-panel__actions--run">
          <Button
            variant="secondary"
            size="sm"
            icon={<ExportIcon size={ICON_SIZE.sm} />}
            disabled={records.length === 0}
            onClick={handleExport}
            data-testid="dns-export"
          >
            Export
          </Button>
          <CopyResultsButton
            getText={copyText}
            disabled={records.length === 0}
            data-testid="dns-copy"
          />
          {/* Keyed apart: the pending Start must not hand its state to Stop. */}
          {running ? (
            <Button
              variant="danger"
              key="stop"
              size="sm"
              icon={<StopIcon size={ICON_SIZE.sm} />}
              pendingLabel="Stopping…"
              onClick={handleCancel}
              data-testid="dns-cancel"
            >
              Stop
            </Button>
          ) : (
            <Button
              variant="primary"
              key="start"
              size="sm"
              icon={<Play size={ICON_SIZE.sm} />}
              pendingLabel="Looking up…"
              errorToast={false}
              successFlash={false}
              type="submit"
              disabled={!!hostnameError}
              {...runPlace.startProps}
              onClick={handleRun}
              data-testid="dns-run"
            >
              Start
            </Button>
          )}
        </div>
      </div>

      {error && <NetworkToolError error={error} code={errorCode} tool="dns-lookup" />}

      {error && isIpNotPtr(lastAsked) && (
        <Callout tone="info" actions={tryButton("PTR")} data-testid="dns-ip-hint">
          {`${lastAsked?.hostname} is an IP address. Ask for its PTR record to find its name.`}
        </Callout>
      )}

      {lastAsked?.queryName && records.length > 0 && (
        <div className="network-panel__caption" data-testid="dns-asked">
          {`PTR for ${askedLabel(lastAsked)}`}
        </div>
      )}

      {emptyFor && (
        <EmptyState
          variant="panel"
          announce
          title={`No ${emptyFor.recordType} records for ${askedLabel(emptyFor)}.`}
          description={`The name exists, but has no ${emptyFor.recordType} record. Try another record type.`}
          action={
            <div className="network-panel__actions">
              {alternativeRecordTypes(emptyFor).map(tryButton)}
            </div>
          }
          data-testid="dns-no-records"
        />
      )}

      <DiagnosticResultsTable
        columns={columns}
        rows={formattedRows}
        rowTestIdPrefix="dns-result"
        footerTestId="dns-footer"
        rowCopies={(i) => rowCopies(recordsTable.rows[i], { id: "value", text: records[i]?.value })}
        rowActions={(i) => (records[i] ? dnsRecordRowActions(records[i]) : [])}
        rowLabel={(i) => (records[i] ? `${records[i].recordType} ${records[i].value}` : "")}
        footer={footer}
      />

      <NetworkToolHistory tool="dns-lookup" onRerun={handleRerun} rerunDisabled={running} />
    </form>
  );
}
