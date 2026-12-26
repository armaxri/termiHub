import type { ConnectStage } from "@/components/ui/ConnectProgress";
import type { ConnectionConfig } from "@/types/terminal";
import { routeVia } from "@/utils/sshRoute";

/**
 * A step of a graphical (VNC / RDP) connect (#5068, #5626): the jump hosts
 * (#9101, routed sessions only), the protocol handshake, authentication, and the
 * first painted frame.
 */
export type GraphicalStep = "tunnel" | "connect" | "authenticate" | "firstFrame";

const LABELS: Record<GraphicalStep, string> = {
  tunnel: "Jump host",
  connect: "Connect",
  authenticate: "Authenticate",
  firstFrame: "First frame",
};

/**
 * The stepper for a graphical connect with `at` reached: earlier steps are
 * done, `at` is active (or failed when `failed`), later ones pending. A
 * routed session goes through its jump hosts first.
 */
export function graphicalStages(
  at: GraphicalStep,
  tunnelled: boolean,
  failed = false
): ConnectStage[] {
  const steps: GraphicalStep[] = tunnelled
    ? ["tunnel", "connect", "authenticate", "firstFrame"]
    : ["connect", "authenticate", "firstFrame"];
  // A direct session has no tunnel step: its connect starts at the handshake.
  const index = Math.max(0, steps.indexOf(at === "connect" && tunnelled ? "tunnel" : at));
  return steps.map((id, i) => ({
    id,
    label: LABELS[id],
    state: i < index ? "done" : i > index ? "pending" : failed ? "failed" : "active",
  }));
}

/**
 * The jump host a graphical connection is routed through — the innermost one,
 * as `user@host` (or just `host`, or a saved connection's id) — or `null` for
 * a direct connection (#5626, #9101).
 */
export function sshTunnelVia(config: ConnectionConfig | undefined | null): string | null {
  const settings = config?.config;
  return settings && typeof settings === "object"
    ? routeVia(settings as Record<string, unknown>)
    : null;
}
