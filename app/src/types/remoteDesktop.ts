/**
 * Types for the protocol-agnostic graphical remote-desktop session layer (#1680).
 *
 * These mirror the Rust `core::connection::graphical` types and the
 * `remote-desktop-*` Tauri event payloads. The whole frontend surface (canvas,
 * toolbar, overlays, input pipeline) is protocol-blind — VNC (#1681) and RDP
 * (#1682) both drive it through these same generic types.
 */
import { RECONNECT_POLICY } from "@/utils/reconnectBackoff";

/**
 * Maximum automatic reconnect attempts (mirrors Rust `MAX_RECONNECT_ATTEMPTS`):
 * the shared reconnect policy's budget (#3730), the same every other
 * reconnect loop uses.
 */
export const MAX_RECONNECT_ATTEMPTS = RECONNECT_POLICY.maxAttempts;

/**
 * Upper bound on either framebuffer dimension, in pixels (mirrors Rust
 * `MAX_FRAMEBUFFER_DIMENSION`). The backend frame pump already drops
 * frames above it; the canvas re-checks before sizing its offscreen buffer.
 */
export const MAX_FRAMEBUFFER_DIMENSION = 8192;

/**
 * Upper bound on either cursor-bitmap dimension, in pixels (mirrors Rust
 * `MAX_CURSOR_DIMENSION`, #3333). The backend cursor pump already strips shapes
 * above it; the canvas re-checks before keeping a shape.
 */
export const MAX_CURSOR_DIMENSION = 256;

/** How the remote desktop fits its tab. */
export type ScaleMode = "fit" | "pixel" | "match";

/** Every scale mode, in toolbar cycle order. */
const ALL_SCALE_MODES: readonly ScaleMode[] = ["fit", "pixel", "match"];

/**
 * Scale modes a fixed-resolution session may use. "Match Window"
 * asks the remote to resize to the tab, which a fixed session never does, so it
 * only toggles between local scaling (Fit) and 1:1 pixels.
 */
const FIXED_SCALE_MODES: readonly ScaleMode[] = ["fit", "pixel"];

/**
 * Whether a graphical connection's settings pin the remote to a fixed
 * resolution (mirrors Rust `fixed_resolution_requested`). Anything
 * other than `resolutionMode: "fixed"` — including a connection saved before
 * the option existed — is dynamic.
 */
export function isFixedResolution(settings: Record<string, unknown>): boolean {
  const mode = settings.resolutionMode;
  return typeof mode === "string" && mode.trim().toLowerCase() === "fixed";
}

/** The scale modes the toolbar cycles through for a session. */
export function scaleModesFor(fixedResolution: boolean): readonly ScaleMode[] {
  return fixedResolution ? FIXED_SCALE_MODES : ALL_SCALE_MODES;
}

/**
 * The scale mode actually applied: a fixed-resolution session that was saved
 * with "Match Window" falls back to "Fit", so it scales locally instead of
 * requesting remote resizes.
 */
export function effectiveScaleMode(mode: ScaleMode, fixedResolution: boolean): ScaleMode {
  return scaleModesFor(fixedResolution).includes(mode) ? mode : "fit";
}

/**
 * Whether a graphical connection's settings ask for a Dynamic resolution that
 * will never resize (#9448): the remote follows the tab only in the "Resize
 * remote to tab" scale mode (`match`), and a multi-monitor session keeps its
 * layout size anyway. `settings` must carry the schema defaults (an absent
 * scale mode is Fit, an absent monitor mode Single).
 */
export function dynamicResolutionStaysPut(settings: Record<string, unknown>): boolean {
  if (settings.resolutionMode !== "dynamic") return false;
  const monitors = settings.monitors;
  if (monitors !== undefined && monitors !== "single") return false;
  return settings.scaleMode !== "match";
}

// The core graphical DTOs are generated from their Rust source of truth
// (crates/core/src/connection/graphical.rs) via ts-rs (ts-rs
// rollout #3088). `GraphicalSessionState` is also referenced within this file
// (the state helpers), so it is imported locally and re-exported. The frame and
// cursor DTOs describe the backend's serde form; the webview receives frames and
// cursor updates as binary channel messages instead and decodes them with
// `app/src/services/remoteDesktopFrames.ts` (#4291).
//
// `GraphicalSessionState` is the frontend's historical name for the Rust
// `GraphicalState` string union — the shared graphical-session lifecycle state
// the frontend renders overlays and the tab state-dot from.
import type { GraphicalState as GraphicalSessionState } from "./generated/GraphicalState";

export type { GraphicalSessionState };
export type { FrameUpdate } from "./generated/FrameUpdate";
export type { CursorUpdate } from "./generated/CursorUpdate";
export type { DirtyRect } from "./generated/DirtyRect";
/**
 * One remote monitor (#3696): its rect, primary flag and scale (percent).
 * `remote_desktop_monitor_layout` reports these in framebuffer coordinates.
 */
export type { MonitorRect } from "./generated/MonitorRect";
export type { CursorShape } from "./generated/CursorShape";

/**
 * A protocol-agnostic input event sent to the backend (matches Rust
 * `InputEvent`, tagged by `kind`). Pointer coordinates are already
 * reverse-scaled to framebuffer pixels before being sent.
 */
export type RemoteDesktopInput =
  | {
      kind: "key";
      /** Physical key (`KeyboardEvent.code`). */
      code: string;
      pressed: boolean;
      /**
       * X11 keysym of the character the user's layout produced, for a
       * printable key (#6929). VNC types it; RDP sends scancodes and ignores it.
       */
      keysym?: number;
    }
  | { kind: "pointer"; x: number; y: number; buttons: number }
  | { kind: "wheel"; x: number; y: number; deltaX: number; deltaY: number };

/**
 * `remote-desktop-clipboard` event payload (remote → local text).
 *
 * Generated from the Rust `RemoteDesktopClipboardEvent` via ts-rs
 * (ts-rs rollout #3088); re-exported under the historical `…Payload` name so
 * consumers stay unchanged.
 */
export type { RemoteDesktopClipboardEvent as RemoteDesktopClipboardPayload } from "./generated/RemoteDesktopClipboardEvent";

/**
 * One file the remote copied to its clipboard, surfaced to the host for a local
 * paste with delayed rendering (#1793/#1804). The bytes are not present — they
 * are fetched from the remote only on the actual paste gesture, keyed by `index`.
 * Generated from the Rust `RemoteClipboardFile` via ts-rs (#3088).
 */
export type { RemoteClipboardFile } from "./generated/RemoteClipboardFile";

/**
 * Dimensions of a remote-desktop clipboard image. The pixels never
 * reach the webview — the backend moves them between the session and the host
 * OS clipboard itself. Generated from the Rust `ClipboardImageInfo` via ts-rs.
 */
export type { ClipboardImageInfo } from "./generated/ClipboardImageInfo";

/**
 * Image-clipboard state the clipboard panel renders from. Generated
 * from the Rust `ClipboardImageStatus` via ts-rs.
 */
export type { ClipboardImageStatus } from "./generated/ClipboardImageStatus";

/**
 * `remote-desktop-state` event payload. Generated from the Rust
 * `RemoteDesktopStateEvent` via ts-rs (#3088); re-exported under the
 * historical `…Payload` name so consumers stay unchanged.
 */
export type { RemoteDesktopStateEvent as RemoteDesktopStatePayload } from "./generated/RemoteDesktopStateEvent";

/**
 * `remote-desktop-cert-prompt` event payload (#1767): the server presented an
 * untrusted certificate and needs an interactive trust decision. `changed`
 * distinguishes first contact (`false`) from a *changed* fingerprint for a
 * previously-trusted host (`true`) — the possible-MITM case the dialog warns
 * about prominently.
 *
 * Generated from the Rust `RemoteDesktopCertPromptEvent` via ts-rs
 * (ts-rs rollout #3088); re-exported under the historical `…Payload` name so
 * consumers stay unchanged.
 */
export type { RemoteDesktopCertPromptEvent as RemoteDesktopCertPromptPayload } from "./generated/RemoteDesktopCertPromptEvent";

/** Human-readable label for a scale mode (for the toolbar menu). */
export const SCALE_MODE_LABELS: Record<ScaleMode, string> = {
  fit: "Fit to tab",
  pixel: "1:1 pixel",
  match: "Resize remote to tab",
};
