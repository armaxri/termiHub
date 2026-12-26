/**
 * The `broadcast@<clientId>` region for the visual checks (#9114): folds the
 * granular `broadcast.*` intents as the backend's `BroadcastStore` does, so a
 * spec that starts a broadcast through the store sees the badges, the ring,
 * the chip, the target notice and the status-bar pill follow.
 */

type Channel = { onmessage?: (frame: unknown) => void };

interface BroadcastView {
  active: boolean;
  sourceTabId: string | null;
  scope: string;
  targetTabIds: string[];
  lastScope: string;
}

const IDLE: BroadcastView = {
  active: false,
  sourceTabId: null,
  scope: "all",
  targetTabIds: [],
  lastScope: "all",
};

const broadcast = { view: { ...IDLE }, channels: [] as Channel[] };

/** Whether `region` is the client-scoped broadcast region. */
export function isBroadcastRegion(region: string): boolean {
  return region.startsWith("broadcast@");
}

/** Subscribe a page channel; returns the current view. */
export function subscribeBroadcast(channel: unknown): BroadcastView {
  if (channel) broadcast.channels.push(channel as Channel);
  return broadcast.view;
}

/** `{source} ∪ targets`, source first, de-duplicated (the Rust `ordered_targets`). */
function orderedTargets(source: string, targets: string[]): string[] {
  return [source, ...targets.filter((id, i) => id !== source && targets.indexOf(id) === i)];
}

/** Fold one `broadcast.*` intent into the view. */
export function foldBroadcast(kind: string, payload: Record<string, unknown>): void {
  const view = broadcast.view;
  const tabId = String(payload.tabId ?? "");
  if (kind === "broadcast.start") {
    const source = String(payload.sourceTabId);
    const scope = String(payload.scope);
    const targets = (payload.targetTabIds as string[] | undefined) ?? [];
    broadcast.view = {
      active: true,
      sourceTabId: source,
      scope,
      lastScope: scope,
      targetTabIds: orderedTargets(source, targets),
    };
  } else if (kind === "broadcast.stop") {
    broadcast.view = { ...view, active: false, sourceTabId: null, targetTabIds: [] };
  } else if (kind === "broadcast.addTarget" && view.active && !view.targetTabIds.includes(tabId)) {
    broadcast.view = { ...view, targetTabIds: [...view.targetTabIds, tabId] };
  } else if (kind === "broadcast.removeTarget") {
    broadcast.view = { ...view, targetTabIds: view.targetTabIds.filter((id) => id !== tabId) };
  }
}

/** Push the view to every subscribed page channel, after the acknowledgement. */
export function pushBroadcast(region: string, version: number): void {
  const frame = { kind: "snapshot" as const, region, version, view: broadcast.view };
  setTimeout(() => {
    for (const channel of broadcast.channels) channel.onmessage?.(frame);
  });
}
