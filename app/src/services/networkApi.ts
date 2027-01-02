/**
 * Tauri command wrappers for built-in network diagnostic tools.
 *
 * Long-running operations (port scan, ping, traceroute) return a task ID.
 * Results arrive via Tauri events — use `listenNetworkEvent` helpers to
 * subscribe.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";

import type {
  DnsRecordType,
  DnsResult,
  HttpCheckResult,
  HttpMonitorState,
  NetworkProgress,
  OpenPortsListing,
  PortScanResult,
  PortScanSummary,
  WolDevice,
  PingResult,
  PingStats,
  PingSweepResult,
  PingSweepSummary,
  TracerouteHop,
} from "@/types/network";
import type { RunLocation } from "@/types/tunnel";
import type { ListFolder } from "@/types/generated/ListFolder";
import type { HttpMonitorCreated } from "@/types/generated/HttpMonitorCreated";

// ── Run location (#2190/#2191) ───────────────────────────────────────────────

/**
 * Set (or clear) which machine a network tool runs on — "This computer" or a
 * named agent. `tool` is the backend tool key (e.g. `ping`, `port_scan`).
 * `RunLocation.ThisComputer` clears the preference (back to the desktop
 * default); a desktop-only tool (the HTTP monitor) rejects an agent location.
 */
export async function setNetworkToolRunLocation(
  tool: string,
  runLocation: RunLocation
): Promise<void> {
  await invoke("set_network_tool_run_location", { tool, runLocation });
}

// ── Port Scanner ─────────────────────────────────────────────────────────────

/**
 * Start a port scan. Returns a task ID. Results stream via events:
 * - `network-scan-result` — individual port result
 * - `network-scan-progress` — throttled `done` of `total` (#9210; not from older agents)
 * - `network-scan-complete` — scan finished
 * - `network-scan-error` — scan failed
 */
export async function networkPortScan(
  host: string,
  ports: string,
  timeoutMs?: number,
  concurrency?: number,
  runLocation?: RunLocation
): Promise<string> {
  return await invoke<string>("network_port_scan", {
    host,
    ports,
    timeoutMs: timeoutMs ?? null,
    concurrency: concurrency ?? null,
    // The tab's own run location (#6878); null: the tool's "Run on" choice.
    runLocation: runLocation ?? null,
  });
}

/** Cancel an in-progress port scan by task ID. */
export async function networkPortScanCancel(taskId: string): Promise<void> {
  await invoke("network_port_scan_cancel", { taskId });
}

/**
 * One-shot TCP reachability probe (issue #1931). Resolves `true` only when a TCP
 * connection to `host:port` is accepted within `timeoutMs` (default 1500 ms on
 * the backend). Used by the session-restore dialog to flag unreachable targets.
 */
export async function probeTargetReachable(
  host: string,
  port: number,
  timeoutMs?: number
): Promise<boolean> {
  return await invoke<boolean>("probe_target_reachable", {
    host,
    port,
    timeoutMs: timeoutMs ?? null,
  });
}

// ── Ping ─────────────────────────────────────────────────────────────────────

/**
 * Start a ping session. Returns a task ID. Results stream via events:
 * - `network-ping-result` — individual ping result
 * - `network-ping-complete` — session ended (with stats)
 * - `network-ping-error` — fatal error
 */
export async function networkPingStart(
  host: string,
  intervalMs?: number,
  count?: number,
  runLocation?: RunLocation
): Promise<string> {
  return await invoke<string>("network_ping_start", {
    host,
    intervalMs: intervalMs ?? null,
    count: count ?? null,
    // The tab's own run location (#6878); null: the tool's "Run on" choice.
    runLocation: runLocation ?? null,
  });
}

/** Stop a running ping session. */
export async function networkPingStop(taskId: string): Promise<void> {
  await invoke("network_ping_stop", { taskId });
}

// ── Ping Sweep ─────────────────────────────────────────────────────────────────

/**
 * Start a subnet / IP-range ping sweep. Returns a task ID. Results stream via
 * events:
 * - `network-sweep-result` — a responding host
 * - `network-sweep-progress` — throttled `done` of `total` (#9210; not from older agents)
 * - `network-sweep-complete` — sweep finished (with summary)
 * - `network-sweep-error` — sweep failed (e.g. invalid range)
 *
 * `host` accepts a single host/IP, a CIDR range (e.g. `192.168.1.0/24`), or a
 * comma-separated mix.
 */
export async function networkPingSweep(
  host: string,
  timeoutMs?: number,
  concurrency?: number,
  resolveHostnames?: boolean,
  runLocation?: RunLocation
): Promise<string> {
  return await invoke<string>("network_ping_sweep", {
    host,
    timeoutMs: timeoutMs ?? null,
    concurrency: concurrency ?? null,
    resolveHostnames: resolveHostnames ?? null,
    // The tab's own run location (#6878); null: the tool's "Run on" choice.
    runLocation: runLocation ?? null,
  });
}

/** Cancel an in-progress ping sweep by task ID. */
export async function networkPingSweepCancel(taskId: string): Promise<void> {
  await invoke("network_ping_sweep_cancel", { taskId });
}

// ── DNS Lookup ───────────────────────────────────────────────────────────────

/** Perform a DNS lookup and return the records. */
export async function networkDnsLookup(
  hostname: string,
  recordType: DnsRecordType,
  server?: string,
  runLocation?: RunLocation
): Promise<DnsResult> {
  return await invoke<DnsResult>("network_dns_lookup", {
    hostname,
    recordType,
    server: server ?? null,
    // The tab's own run location (#6878); null: the tool's "Run on" choice.
    runLocation: runLocation ?? null,
  });
}

// ── Open Ports ───────────────────────────────────────────────────────────────

/**
 * List the listening ports, with what the listing could not see when it ran
 * without enough rights (`partial`, #9211).
 */
export async function networkOpenPorts(): Promise<OpenPortsListing> {
  return await invoke<OpenPortsListing>("network_open_ports");
}

// ── Traceroute ───────────────────────────────────────────────────────────────

/**
 * Start a traceroute. Returns a task ID. Results stream via events:
 * - `network-traceroute-hop` — single hop result
 * - `network-traceroute-complete` — trace finished
 * - `network-traceroute-error` — trace failed
 */
export async function networkTraceroute(
  host: string,
  maxHops?: number,
  runLocation?: RunLocation
): Promise<string> {
  return await invoke<string>("network_traceroute", {
    host,
    maxHops: maxHops ?? null,
    // The tab's own run location (#6878); null: the tool's "Run on" choice.
    runLocation: runLocation ?? null,
  });
}

/** Cancel a running traceroute. */
export async function networkTracerouteCancel(taskId: string): Promise<void> {
  await invoke("network_traceroute_cancel", { taskId });
}

// ── Wake-on-LAN ──────────────────────────────────────────────────────────────

/** Send a Wake-on-LAN magic packet. */
export async function networkWolSend(mac: string, broadcast: string, port: number): Promise<void> {
  await invoke("network_wol_send", { mac, broadcast, port });
}

/** List saved WoL devices. */
export async function networkWolDevicesList(): Promise<WolDevice[]> {
  return await invoke<WolDevice[]>("network_wol_devices_list");
}

/** Save (add or update) a WoL device. */
export async function networkWolDeviceSave(device: WolDevice): Promise<void> {
  await invoke("network_wol_device_save", { device });
}

/** Delete a saved WoL device. */
export async function networkWolDeviceDelete(deviceId: string): Promise<void> {
  await invoke("network_wol_device_delete", { deviceId });
}

/** Put the saved WoL devices in the given id order, the user's order (#9686). */
export async function networkWolDeviceReorder(deviceIds: string[]): Promise<void> {
  await invoke("network_wol_device_reorder", { deviceIds });
}

// ── HTTP Monitor ─────────────────────────────────────────────────────────────

/**
 * Start a new HTTP monitor. Returns the monitor ID.
 *
 * `runLocation` chooses where the monitor runs — "This computer" (default) or a
 * named agent, which probes the target from its own vantage and streams the
 * checks back (#2592). `name` and `description` are the optional row name and
 * one-line description the user gave the monitor (#5789).
 *
 * A rejection means nothing was saved. A monitor saved whose start its agent
 * refused resolves with `started: false` and the reason (#10199): it is listed,
 * so it is opened, never created again.
 */
export async function networkHttpMonitorStart(
  url: string,
  intervalMs?: number,
  method?: string,
  expectedStatus?: number,
  timeoutMs?: number,
  runLocation?: RunLocation,
  allowPrivateNetwork?: boolean,
  name?: string,
  description?: string
): Promise<HttpMonitorCreated> {
  return await invoke<HttpMonitorCreated>("network_http_monitor_start", {
    url,
    intervalMs: intervalMs ?? null,
    method: method ?? null,
    expectedStatus: expectedStatus ?? null,
    timeoutMs: timeoutMs ?? null,
    runLocation: runLocation ?? null,
    allowPrivateNetwork: allowPrivateNetwork ?? null,
    name: name ?? null,
    description: description ?? null,
  });
}

/**
 * Edit a saved HTTP monitor in place (#6343): its settings, name, description
 * and run location change; its id and recorded checks stay. A running monitor
 * is restarted with the new settings; a stopped one stays stopped.
 */
export async function networkHttpMonitorUpdate(
  monitorId: string,
  url: string,
  intervalMs?: number,
  method?: string,
  expectedStatus?: number,
  timeoutMs?: number,
  runLocation?: RunLocation,
  allowPrivateNetwork?: boolean,
  name?: string,
  description?: string
): Promise<void> {
  await invoke("network_http_monitor_update", {
    monitorId,
    url,
    intervalMs: intervalMs ?? null,
    method: method ?? null,
    expectedStatus: expectedStatus ?? null,
    timeoutMs: timeoutMs ?? null,
    runLocation: runLocation ?? null,
    allowPrivateNetwork: allowPrivateNetwork ?? null,
    name: name ?? null,
    description: description ?? null,
  });
}

/** Stop a running HTTP monitor, keeping it listed so it can be resumed. */
export async function networkHttpMonitorStop(monitorId: string): Promise<void> {
  await invoke("network_http_monitor_stop", { monitorId });
}

/** Remove an HTTP monitor entirely (cancel + delete its persisted config). */
export async function networkHttpMonitorRemove(monitorId: string): Promise<void> {
  await invoke("network_http_monitor_remove", { monitorId });
}

/** Pause a running HTTP monitor (suspend polling, keep the loop alive). */
export async function networkHttpMonitorPause(monitorId: string): Promise<void> {
  await invoke("network_http_monitor_pause", { monitorId });
}

/** Resume a paused or stopped HTTP monitor with the same config. */
export async function networkHttpMonitorResume(monitorId: string): Promise<void> {
  await invoke("network_http_monitor_resume", { monitorId });
}

/** Stop every running HTTP monitor at once (Kill All). */
export async function networkHttpMonitorStopAll(): Promise<void> {
  await invoke("network_http_monitor_stop_all");
}

/** Store the user's order of the HTTP monitors: their full id order (#7977). */
export async function networkHttpMonitorReorder(monitorIds: string[]): Promise<void> {
  await invoke("network_http_monitor_reorder", { monitorIds });
}

/** The Monitors folders, in sibling order (#9935). */
export async function networkHttpMonitorFolders(): Promise<ListFolder[]> {
  return await invoke<ListFolder[]>("network_http_monitor_folders");
}

/** Store the whole Monitors folder list: create, rename, move, sort, open/close (#9935). */
export async function networkHttpMonitorSaveFolders(folders: ListFolder[]): Promise<void> {
  await invoke("network_http_monitor_save_folders", { folders });
}

/** Delete a Monitors folder; its monitors and subfolders move to its parent (#9935). */
export async function networkHttpMonitorDeleteFolder(folderId: string): Promise<void> {
  await invoke("network_http_monitor_delete_folder", { folderId });
}

/** Put monitors into a folder; `null` is the top level (#9935). */
export async function networkHttpMonitorMoveToFolder(
  monitorIds: string[],
  folderId: string | null
): Promise<void> {
  await invoke("network_http_monitor_move_to_folder", { monitorIds, folderId });
}

/** List all HTTP monitors and their current state. */
export async function networkHttpMonitorList(): Promise<HttpMonitorState[]> {
  return await invoke<HttpMonitorState[]>("network_http_monitor_list");
}

// ── Event listeners ───────────────────────────────────────────────────────────

/**
 * The payload of every network tool `*-error` event: the failure's text and,
 * from a current backend, its machine slug (#6846) — `dns`, `timeout`,
 * `unreachable`, `permission_denied`, `invalid_params`, … Absent for an
 * uncategorised failure and for one an older agent reported.
 */
export interface NetworkToolErrorPayload {
  taskId: string;
  error: string;
  code?: string;
}

/** Listen for port scan result events. */
export function onScanResult(
  cb: (payload: { taskId: string } & PortScanResult) => void
): Promise<UnlistenFn> {
  return listen<{ taskId: string } & PortScanResult>("network-scan-result", (e) => cb(e.payload));
}

/** Listen for throttled port scan progress: `done` of `total` probes (#9210). */
export function onScanProgress(
  cb: (payload: { taskId: string } & NetworkProgress) => void
): Promise<UnlistenFn> {
  return listen<{ taskId: string } & NetworkProgress>("network-scan-progress", (e) =>
    cb(e.payload)
  );
}

/** Listen for port scan complete events. */
export function onScanComplete(
  cb: (payload: { taskId: string; summary: PortScanSummary }) => void
): Promise<UnlistenFn> {
  return listen<{ taskId: string; summary: PortScanSummary }>("network-scan-complete", (e) =>
    cb(e.payload)
  );
}

/** Listen for fatal port scan errors (e.g. invalid target / DNS resolution failure). */
export function onScanError(cb: (payload: NetworkToolErrorPayload) => void): Promise<UnlistenFn> {
  return listen<NetworkToolErrorPayload>("network-scan-error", (e) => cb(e.payload));
}

/** Listen for ping result events. */
export function onPingResult(
  cb: (payload: { taskId: string; result: PingResult }) => void
): Promise<UnlistenFn> {
  return listen<{ taskId: string; result: PingResult }>("network-ping-result", (e) =>
    cb(e.payload)
  );
}

/** Listen for ping session complete events. */
export function onPingComplete(
  cb: (payload: { taskId: string; stats: PingStats; canceled: boolean }) => void
): Promise<UnlistenFn> {
  return listen<{ taskId: string; stats: PingStats; canceled: boolean }>(
    "network-ping-complete",
    (e) => cb(e.payload)
  );
}

/** Listen for fatal ping session errors (e.g. DNS resolution failure). */
export function onPingError(cb: (payload: NetworkToolErrorPayload) => void): Promise<UnlistenFn> {
  return listen<NetworkToolErrorPayload>("network-ping-error", (e) => cb(e.payload));
}

/** Listen for ping sweep result events (one per responding host). */
export function onSweepResult(
  cb: (payload: { taskId: string } & PingSweepResult) => void
): Promise<UnlistenFn> {
  return listen<{ taskId: string } & PingSweepResult>("network-sweep-result", (e) => cb(e.payload));
}

/** Listen for throttled ping sweep progress: `done` of `total` hosts (#9210). */
export function onSweepProgress(
  cb: (payload: { taskId: string } & NetworkProgress) => void
): Promise<UnlistenFn> {
  return listen<{ taskId: string } & NetworkProgress>("network-sweep-progress", (e) =>
    cb(e.payload)
  );
}

/** Listen for ping sweep complete events. */
export function onSweepComplete(
  cb: (payload: { taskId: string; summary: PingSweepSummary; canceled: boolean }) => void
): Promise<UnlistenFn> {
  return listen<{ taskId: string; summary: PingSweepSummary; canceled: boolean }>(
    "network-sweep-complete",
    (e) => cb(e.payload)
  );
}

/** Listen for fatal ping sweep errors (e.g. invalid CIDR / range). */
export function onSweepError(cb: (payload: NetworkToolErrorPayload) => void): Promise<UnlistenFn> {
  return listen<NetworkToolErrorPayload>("network-sweep-error", (e) => cb(e.payload));
}

/** Listen for traceroute hop events. */
export function onTracerouteHop(
  cb: (payload: { taskId: string; hop: TracerouteHop }) => void
): Promise<UnlistenFn> {
  return listen<{ taskId: string; hop: TracerouteHop }>("network-traceroute-hop", (e) =>
    cb(e.payload)
  );
}

/** Listen for traceroute complete events. */
export function onTracerouteComplete(
  cb: (payload: { taskId: string }) => void
): Promise<UnlistenFn> {
  return listen<{ taskId: string }>("network-traceroute-complete", (e) => cb(e.payload));
}

/** Listen for fatal traceroute errors (e.g. DNS resolution failure). */
export function onTracerouteError(
  cb: (payload: NetworkToolErrorPayload) => void
): Promise<UnlistenFn> {
  return listen<NetworkToolErrorPayload>("network-traceroute-error", (e) => cb(e.payload));
}

/** Listen for HTTP monitor check events. */
export function onHttpMonitorCheck(cb: (payload: HttpCheckResult) => void): Promise<UnlistenFn> {
  return listen<HttpCheckResult>("network-http-monitor-check", (e) => cb(e.payload));
}

/**
 * Listen for a monitor whose row says more than fresh numbers: its agent went
 * or came back, a stop was confirmed (#6052).
 */
export function onHttpMonitorChanged(cb: () => void): Promise<UnlistenFn> {
  return listen("network-http-monitor-changed", () => cb());
}
