import { describe, expect, it } from "vitest";
import {
  SLOW_CONNECT_THRESHOLD_SECONDS,
  STAGE_ADVANCING_WINDOW_MS,
  slowConnectHint,
  type SlowConnectInput,
} from "./slowConnectHint";

const SLOW = SLOW_CONNECT_THRESHOLD_SECONDS;
const hint = (input: Partial<SlowConnectInput>) =>
  slowConnectHint({
    phase: "connecting",
    sessionType: "ssh",
    viaAgent: false,
    elapsedSeconds: SLOW,
    ...input,
  });

describe("slowConnectHint (#8642)", () => {
  it("shows nothing before the threshold", () => {
    expect(hint({ elapsedSeconds: SLOW - 1 })).toBeNull();
  });

  it.each(["ssh", "telnet", ""])("blames the host for a %s connect", (sessionType) => {
    expect(hint({ sessionType })).toMatch(/the host may be slow/);
  });

  it("blames the agent's host for an agent session, even a local shell on it", () => {
    expect(hint({ sessionType: "local", viaAgent: true })).toMatch(/the host may be slow/);
  });

  it.each(["local", "serial"])("has no host to blame for a %s connect", (sessionType) => {
    expect(hint({ sessionType })).toBeNull();
  });

  it("names the container runtime for Docker", () => {
    const text = hint({ sessionType: "docker" });
    expect(text).toMatch(/container runtime/);
    expect(text).not.toMatch(/host/);
  });

  it("says the distribution is starting for WSL", () => {
    const text = hint({ sessionType: "wsl" });
    expect(text).toMatch(/distribution is starting/);
    expect(text).not.toMatch(/host/);
  });

  it("stays quiet while a stage still reports progress, such as an image pull", () => {
    expect(
      hint({ sessionType: "docker", elapsedSeconds: 90, msSinceLastReport: 2_000 })
    ).toBeNull();
    expect(
      hint({
        sessionType: "docker",
        elapsedSeconds: 90,
        msSinceLastReport: STAGE_ADVANCING_WINDOW_MS,
      })
    ).toMatch(/container runtime/);
  });

  it("is never added while reconnecting: the last attempt's cause says why", () => {
    expect(hint({ phase: "retrying", elapsedSeconds: 120 })).toBeNull();
  });
});
