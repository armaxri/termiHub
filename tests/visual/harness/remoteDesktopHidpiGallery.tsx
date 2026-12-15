/**
 * The real `RemoteDesktopCanvas` (#6928) in a 400×250 CSS-pixel box, in the
 * scale mode named by `?mode=` (`pixel` default, `fit`, `match`), fed one
 * 800×500 test-pattern frame through a mocked frame channel. The pattern has
 * one-pixel stripes, so a canvas that is not sized in device pixels blurs or
 * drops them. Audited by tests/visual/remoteDesktopHidpi.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { Channel } from "@tauri-apps/api/core";

import "../../../app/src/styles/global.css";
import "../../../app/src/components/RemoteDesktop/RemoteDesktopTab.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { RemoteDesktopCanvas } from "../../../app/src/components/RemoteDesktop/RemoteDesktopCanvas";
import {
  KIND_FRAME,
  RECT_ENCODING_RGBA,
  WIRE_VERSION,
} from "../../../app/src/services/remoteDesktopFrames";
import type { ScaleMode } from "../../../app/src/types/remoteDesktop";

/** The remote framebuffer: twice the box, so DPR 2 shows it 1:1. */
const FB_WIDTH = 800;
const FB_HEIGHT = 500;

declare global {
  interface Window {
    /** The sizes Match Window asked for, as `[width, height, scalePercent]`. */
    __RD_RESIZES__: number[][];
  }
}

/** Black/white one-pixel vertical stripes on the left half, text on the right. */
function testPattern(): Uint8ClampedArray {
  const canvas = document.createElement("canvas");
  canvas.width = FB_WIDTH;
  canvas.height = FB_HEIGHT;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, FB_WIDTH, FB_HEIGHT);
  ctx.fillStyle = "#000000";
  for (let x = 0; x < FB_WIDTH / 2; x += 2) ctx.fillRect(x, 0, 1, FB_HEIGHT);
  ctx.font = "13px sans-serif";
  for (let line = 0; line < 30; line++) {
    ctx.fillText("The quick brown fox jumps over the lazy dog", FB_WIDTH / 2 + 8, 20 + line * 16);
  }
  return ctx.getImageData(0, 0, FB_WIDTH, FB_HEIGHT).data;
}

/** One full frame in the binary frame-channel wire format (wire v2). */
function encodeFrame(pixels: Uint8ClampedArray): ArrayBuffer {
  const buf = new ArrayBuffer(16 + 24 + pixels.length);
  const view = new DataView(buf);
  view.setUint8(0, KIND_FRAME);
  view.setUint8(1, WIRE_VERSION);
  view.setUint32(4, FB_WIDTH, true);
  view.setUint32(8, FB_HEIGHT, true);
  view.setUint32(12, 1, true);
  view.setUint32(16 + 8, FB_WIDTH, true);
  view.setUint32(16 + 12, FB_HEIGHT, true);
  view.setUint32(16 + 16, RECT_ENCODING_RGBA, true);
  view.setUint32(16 + 20, pixels.length, true);
  new Uint8Array(buf, 40).set(pixels);
  return buf;
}

window.__RD_RESIZES__ = [];
mockWindows("main");
mockIPC((cmd, args) => {
  if (cmd === "remote_desktop_subscribe_frames") {
    const channel = (args as { channel: Channel<ArrayBuffer> }).channel;
    // After the subscription resolved, as the backend's first frame would.
    setTimeout(() => channel.onmessage(encodeFrame(testPattern())), 0);
    return 1;
  }
  return null;
});

const params = new URLSearchParams(location.search);
applyTheme("dark");
const mode = (params.get("mode") ?? "pixel") as ScaleMode;
const noop = () => {};

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <div data-testid="rd-hidpi-box" style={{ width: 400, height: 250, overflow: "hidden" }}>
      <RemoteDesktopCanvas
        sessionId="rd-hidpi"
        scaleMode={mode}
        viewOnly
        onInput={noop}
        onResize={(width, height, scale) => window.__RD_RESIZES__.push([width, height, scale])}
      />
    </div>
  </React.StrictMode>
);
