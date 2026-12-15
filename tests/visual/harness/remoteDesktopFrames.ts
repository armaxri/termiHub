/**
 * A stand-in remote desktop for the visual harness (#6934): the mock backend
 * answers a canvas's frame subscription with one binary frame in the backend's
 * wire format (`app/src/services/remoteDesktopFrames.ts`, version 2, one RGBA
 * rect), painted with a wallpaper, a taskbar and an application window per
 * monitor. A session then paints its first frame and shows its in-session
 * surfaces (toolbar, clipboard panel, Files popover) over a real picture, not
 * a blank canvas.
 */

/** What the mock desktop looks like. */
export interface MockDesktop {
  /** Framebuffer size in pixels. */
  width: number;
  height: number;
  /** Monitors side by side, each with its own taskbar and window (default 1). */
  monitors?: number;
}

/** A Tauri `Channel` as the mock IPC hands it over: its handler is callable. */
interface FrameChannel {
  onmessage?: (message: unknown) => void;
}

const KIND_FRAME = 1;
const WIRE_VERSION = 2;
const FRAME_HEADER_LEN = 16;
const RECT_HEADER_LEN = 24;
const RECT_ENCODING_RGBA = 0;

/** Paint one monitor's worth of desktop at `x`. */
function paintMonitor(
  ctx: OffscreenCanvasRenderingContext2D,
  x: number,
  width: number,
  height: number,
  index: number
): void {
  const wallpaper = ctx.createLinearGradient(x, 0, x + width, height);
  wallpaper.addColorStop(0, "#1f4f7a");
  wallpaper.addColorStop(1, "#3f8fa8");
  ctx.fillStyle = wallpaper;
  ctx.fillRect(x, 0, width, height);

  // Taskbar with a start button and a clock.
  const bar = Math.max(28, Math.round(height * 0.05));
  ctx.fillStyle = "#20242c";
  ctx.fillRect(x, height - bar, width, bar);
  ctx.fillStyle = "#4c9be8";
  ctx.fillRect(x + 10, height - bar + 6, bar - 12, bar - 12);
  ctx.fillStyle = "#e6e6e6";
  ctx.font = `${Math.round(bar * 0.45)}px sans-serif`;
  ctx.textBaseline = "middle";
  ctx.fillText("14:32", x + width - 60, height - bar / 2);

  // An application window.
  const wx = x + Math.round(width * 0.12);
  const wy = Math.round(height * 0.12);
  const ww = Math.round(width * 0.56);
  const wh = Math.round(height * 0.6);
  ctx.fillStyle = "rgba(0,0,0,0.25)";
  ctx.fillRect(wx + 6, wy + 8, ww, wh);
  ctx.fillStyle = "#f4f5f7";
  ctx.fillRect(wx, wy, ww, wh);
  ctx.fillStyle = "#2d3a4a";
  ctx.fillRect(wx, wy, ww, 30);
  ctx.fillStyle = "#ffffff";
  ctx.font = "15px sans-serif";
  ctx.fillText(index === 0 ? "Quarterly report.xlsx" : "Build dashboard", wx + 12, wy + 15);
  ctx.fillStyle = "#c9ced6";
  for (let row = 0; row < 9; row++) {
    const y = wy + 52 + row * 26;
    if (y > wy + wh - 20) break;
    ctx.fillRect(wx + 16, y, Math.round(ww * (0.35 + ((row * 37) % 50) / 100)), 10);
  }

  // Desktop icons.
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = "#f0c64a";
    ctx.fillRect(x + width - 70, 30 + i * 80, 40, 32);
    ctx.fillStyle = "#ffffff";
    ctx.font = "12px sans-serif";
    ctx.fillText(["Projects", "Reports", "Tools"][i], x + width - 74, 76 + i * 80);
  }
}

/** One full frame of the mock desktop, as the backend's frame channel sends it. */
export function desktopFrame(desktop: MockDesktop): ArrayBuffer {
  const { width, height } = desktop;
  const monitors = Math.max(1, desktop.monitors ?? 1);
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d context for the mock desktop");
  const each = Math.floor(width / monitors);
  for (let i = 0; i < monitors; i++) paintMonitor(ctx, i * each, each, height, i);
  const pixels = ctx.getImageData(0, 0, width, height).data;

  const buf = new ArrayBuffer(FRAME_HEADER_LEN + RECT_HEADER_LEN + pixels.length);
  const view = new DataView(buf);
  view.setUint8(0, KIND_FRAME);
  view.setUint8(1, WIRE_VERSION);
  view.setUint32(4, width, true);
  view.setUint32(8, height, true);
  view.setUint32(12, 1, true);
  const rect = FRAME_HEADER_LEN;
  view.setUint32(rect, 0, true);
  view.setUint32(rect + 4, 0, true);
  view.setUint32(rect + 8, width, true);
  view.setUint32(rect + 12, height, true);
  view.setUint32(rect + 16, RECT_ENCODING_RGBA, true);
  view.setUint32(rect + 20, pixels.length, true);
  new Uint8Array(buf, FRAME_HEADER_LEN + RECT_HEADER_LEN).set(pixels);
  return buf;
}

const channels: FrameChannel[] = [];

/** Remember a canvas's frame channel (`remote_desktop_subscribe_frames`). */
export function subscribeDesktopFrames(channel: unknown): number {
  if (channel) channels.push(channel as FrameChannel);
  return channels.length;
}

/**
 * Answer `remote_desktop_request_full_frame`: send the desktop on every
 * channel, after the command resolved, as the backend's frame pump does.
 */
export function sendDesktopFrame(desktop: MockDesktop | undefined): void {
  if (!desktop) return;
  setTimeout(() => {
    for (const channel of channels) channel.onmessage?.(desktopFrame(desktop));
  }, 0);
}
