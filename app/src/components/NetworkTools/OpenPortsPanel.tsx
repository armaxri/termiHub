import { useState, useEffect, useCallback, useRef } from "react";
import { RefreshCw } from "lucide-react";
import { ExportIcon } from "@/components/ui/transferIcons";
import { Button, Field, Input, Select, EmptyState, PaneNotice, Tooltip } from "@/components/ui";
import { networkOpenPorts } from "@/services/networkApi";
import type { DiagnosticStatus, OpenPort, OpenPortsPartial, PortProtocol } from "@/types/network";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { NetworkToolError, useRunPlace } from "./NetworkToolError";
import { HIDDEN_OWNER_TOOLTIP, openPortsFooter, openPortsPartialCopy } from "./openPortsPartial";
import { DiagnosticResultsTable, type ResultColumn } from "./DiagnosticResultsTable";
import { BreakableHost } from "./BreakableHost";
import { exportNetworkResults, openPortsTable, openPortsToCsv } from "./exportResults";
import { CopyResultsButton } from "./CopyResultsButton";
import { resultsToText, rowCopies } from "./copyResults";
import { openPortRowActions } from "@/utils/networkToolActions";
import { useTabRunLocation } from "./networkToolTab";
import { NetworkToolHistory } from "./NetworkToolHistory";
import { recordToolRun } from "./runHistory";
import { errorMessage } from "@/utils/errorMessage";
import { parseBackendError } from "@/utils/backendErrorCode";
import { frontendLog } from "@/utils/frontendLog";
import { useRunLocationStore } from "@/store/runLocationStore";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { NetworkPanelHeader } from "./NetworkPanelHeader";
import { useRunLocationReady } from "./useRunLocationReady";
import { useReportNetworkRunState } from "./networkToolRunState";
/** Protocol-filter dropdown options. */
const PROTOCOL_OPTIONS = [
  { value: "All", label: "All" },
  { value: "TCP", label: "TCP" },
  { value: "UDP", label: "UDP" },
];

/** Open Ports Viewer diagnostic tab content. */
export function OpenPortsPanel() {
  const [loaded, setLoaded] = useState(false);
  const [ports, setPorts] = useState<OpenPort[]>([]);
  // What the listing could not see without enough rights (#9211).
  const [partial, setPartial] = useState<OpenPortsPartial | null>(null);
  const [filter, setFilter] = useState("");
  const [protocolFilter, setProtocolFilter] = useState<PortProtocol | "All">("All");
  const [error, setError] = useState<string | null>(null);
  // The failure's machine slug (#6846), read with `error`.
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const inFlight = useRef<Promise<void> | null>(null);
  // Where it lists must be able to take the run (#8337): no listing, not even
  // the automatic one, while the agent it runs on is not connected.
  const runPlace = useRunLocationReady("open-ports");
  const place = useRunPlace("open-ports");
  // Read by the run's summary; a ref so a new place object each render does
  // not re-create the listing callback (and re-run the automatic listing).
  const placeRef = useRef(place);
  useEffect(() => {
    placeRef.current = place;
  }, [place]);
  const placeReady = runPlace.ready;
  // A listing's run state, shown on the tab like every network tool's (#8438).
  const status: DiagnosticStatus = loading
    ? "running"
    : error
      ? "error"
      : loaded
        ? "completed"
        : "idle";
  useReportNetworkRunState(status);

  const runListing = useCallback(async () => {
    setError(null);
    const startedAt = new Date().toISOString();
    try {
      const result = await networkOpenPorts();
      setPorts(result.ports);
      setPartial(result.partial ?? null);
      setLoaded(true);
      void recordToolRun({
        tool: "open-ports",
        status: "completed",
        startedAt,
        params: {},
        summary: openPortsFooter(
          result.ports.length,
          result.ports.length,
          false,
          result.partial,
          placeRef.current
        ),
        table: openPortsTable(result.ports),
      });
    } catch (err) {
      const failure = parseBackendError(err);
      // A failed listing shows no list (#8338): an earlier run's ports under
      // "none can be listed" would contradict the failure.
      setPorts([]);
      setPartial(null);
      setLoaded(false);
      setError(failure.message);
      setErrorCode(failure.code ?? null);
      void recordToolRun({
        tool: "open-ports",
        status: "error",
        startedAt,
        params: {},
        summary: "Listing failed",
        error: errorMessage(err),
      });
      frontendLog("open_ports", `Failed to list open ports: ${errorMessage(err)}`);
      throw err; // keep the async Button in its error path (no false success flash)
    }
  }, []);

  // One listing at a time (#3814): a Refresh or history re-run while the
  // mount-load (or an earlier Refresh) is still in flight joins that run
  // instead of stacking a second backend listing.
  const handleRefresh = useCallback((): Promise<void> => {
    if (!placeReady) return Promise.resolve();
    if (inFlight.current) return inFlight.current;
    setLoading(true);
    const run = runListing().finally(() => {
      inFlight.current = null;
      setLoading(false);
    });
    inFlight.current = run;
    return run;
  }, [runListing, placeReady]);

  // Auto-load listening ports on mount (and once the agent it runs on
  // connects) so the panel opens populated; Refresh
  // remains for an explicit re-fetch. The handler throws to keep the Refresh
  // Button's error path; the error is already surfaced inline via setError, so
  // only log it here.
  const refreshSurfacedInline = useCallback(() => {
    void handleRefresh().catch((err: unknown) =>
      frontendLog("open_ports", `refresh failed (shown inline): ${errorMessage(err)}`)
    );
  }, [handleRefresh]);
  useEffect(() => {
    refreshSurfacedInline();
  }, [refreshSurfacedInline]);

  // The list belongs to one vantage (this computer or an agent host).
  // When "Run on" changes, drop the stale list rather than show one host's
  // ports under another's label; Refresh then lists the new vantage. (An
  // automatic re-fetch here could race the backend recording the new choice.)
  const location = useRunLocationStore((s) => s.networkToolLocations["open-ports"]);
  const tabLocation = useTabRunLocation();
  const previousLocation = useRef(location);
  useEffect(() => {
    if (previousLocation.current === location) return;
    previousLocation.current = location;
    setPorts([]);
    setPartial(null);
    setLoaded(false);
    setError(null);
  }, [location]);

  const filtered = ports.filter((p) => {
    if (protocolFilter !== "All" && p.protocol !== protocolFilter) return false;
    if (filter) {
      // Deliberately exact substring matching rather than the shared
      // diacritic-insensitive `itemMatchesQuery` (#4582):
      // addresses, ports, PIDs and process names are literal technical tokens,
      // and `:80` must not be widened by any normalization.
      const q = filter.toLowerCase();
      return (
        p.localAddr.toLowerCase().includes(q) ||
        (p.process ?? "").toLowerCase().includes(q) ||
        String(p.pid ?? "").includes(q)
      );
    }
    return true;
  });

  const columns: ResultColumn[] = [
    { key: "protocol", label: "Proto", fit: "nowrap" },
    { key: "localAddr", label: "Local address", fit: "wrap" },
    { key: "pid", label: "PID", fit: "nowrap" },
    { key: "process", label: "Process", fit: "wrap" },
  ];

  // Another user's socket whose owner could not be read says why (#9211).
  const ownersHidden = partial?.reason === "otherUsersProcessesHidden";
  const formattedRows = filtered.map((p) => ({
    protocol: p.protocol,
    localAddr: <BreakableHost text={p.localAddr} />,
    pid: p.pid ?? (ownersHidden ? <HiddenOwner /> : "—"),
    process: p.process ?? (ownersHidden ? <HiddenOwner /> : "—"),
  }));
  const partialCopy = loaded && partial ? openPortsPartialCopy(partial, place) : null;
  const footer = loaded
    ? openPortsFooter(filtered.length, ports.length, filter !== "", partial, place)
    : null;
  // A row's port check runs where the ports were listed (#9808).
  const listedOn = tabLocation ?? location;

  // Export and Copy write the rows as filtered (#9808); Copy leads with where
  // they were listed and the footer's summary.
  const handleExport = () => exportNetworkResults("open-ports", openPortsToCsv(filtered));
  const copyText = () =>
    resultsToText(
      [
        place.kind === "agent" ? `Open ports on ${place.name}` : "Open ports on this computer",
        footer,
      ],
      openPortsTable(filtered)
    );
  const hasRows = loaded && filtered.length > 0;

  return (
    <div className="network-panel" data-testid="open-ports-panel">
      <NetworkPanelHeader
        title="Open ports"
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              icon={<ExportIcon size={ICON_SIZE.sm} />}
              disabled={!hasRows}
              onClick={handleExport}
              data-testid="open-ports-export"
            >
              Export
            </Button>
            <CopyResultsButton
              getText={copyText}
              disabled={!hasRows}
              data-testid="open-ports-copy"
            />
            <Button
              variant="primary"
              size="sm"
              icon={<RefreshCw size={ICON_SIZE.sm} />}
              pendingLabel="Refreshing…"
              errorToast={false}
              successFlash={false}
              onClick={handleRefresh}
              disabled={loading}
              {...runPlace.startProps}
              aria-busy={loading || undefined}
              data-testid="open-ports-refresh"
            >
              {loading ? "Refreshing…" : "Refresh"}
            </Button>
          </>
        }
      />

      <div className="network-panel__form">
        <Field className="network-panel__field" label="Filter" htmlFor="open-ports-filter">
          <Input
            id="open-ports-filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="address, process, pid…"
            data-testid="open-ports-filter"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Protocol"
          htmlFor="open-ports-protocol"
        >
          <Select
            value={protocolFilter}
            onChange={(value) => setProtocolFilter(value as PortProtocol | "All")}
            options={PROTOCOL_OPTIONS}
            aria-label="Protocol filter"
            data-testid="open-ports-protocol"
          />
        </Field>
      </div>

      {error && <NetworkToolError error={error} code={errorCode} tool="open-ports" />}

      {/* While a listing failed, the error says what to do; "Click Refresh"
          would only fail again (#6836). */}
      {!loaded && !error && placeReady && (
        <EmptyState
          variant="panel"
          loading={loading}
          title={loading ? "Listing listening ports…" : "Click “Refresh” to list listening ports"}
          data-testid="open-ports-placeholder"
        />
      )}

      {/* A list the listing's rights could not see all of says so, why,
          and how to see the rest (#9211). */}
      {partialCopy && (
        <PaneNotice
          placement="inline"
          tone="warning"
          icon={<MEANING_ICONS.warning className={MEANING_TONE_CLASS.warning} />}
          heading={partialCopy.heading}
          subheading={partialCopy.text}
          cause={partial?.reason}
          data-testid="open-ports-partial"
        />
      )}

      <DiagnosticResultsTable
        columns={columns}
        rows={formattedRows}
        rowTestIdPrefix="open-ports-result"
        footerTestId="open-ports-footer"
        rowActions={(i) => {
          const p = filtered[i];
          return p ? openPortRowActions(p.protocol, p.localAddr, listedOn) : [];
        }}
        rowCopies={(i) => {
          const p = filtered[i];
          return p
            ? rowCopies(openPortsTable([p]).rows[0], { id: "address", text: p.localAddr })
            : [];
        }}
        rowLabel={(i) => (filtered[i] ? `${filtered[i].protocol} ${filtered[i].localAddr}` : "")}
        footer={footer}
      />

      <NetworkToolHistory
        tool="open-ports"
        onRerun={refreshSurfacedInline}
        rerunDisabled={loading}
      />
    </div>
  );
}

/** A "—" PID/Process cell of another user's socket, with why it is blank (#9211). */
function HiddenOwner() {
  return (
    <Tooltip content={HIDDEN_OWNER_TOOLTIP} side="top">
      <span
        className="network-panel__hidden-owner"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- focusable so a keyboard user can open its tooltip (WCAG 1.4.13); the tooltip becomes its description
        tabIndex={0}
        data-testid="open-ports-hidden-owner"
      >
        —
      </span>
    </Tooltip>
  );
}
