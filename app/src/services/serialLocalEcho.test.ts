/**
 * Local echo for serial tabs (#7110): what is shown for sent input, where a
 * tab's switch starts, and that each send echoes once and only when on.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { useAppStore } from "@/store/appStore";
import type { ConnectionConfig } from "@/types/terminal";
import {
  configuredLocalEcho,
  echoLocalInput,
  isLocalEchoOn,
  isSerialConfig,
  localEchoText,
  registerLocalEchoTarget,
  resetLocalEchoTargets,
  seedLocalEcho,
  toggleLocalEcho,
} from "./serialLocalEcho";

const serial = (config: Record<string, unknown> = {}): ConnectionConfig =>
  ({ type: "serial", config: { port: "/dev/ttyUSB0", ...config } }) as ConnectionConfig;
const agentSerial = (config: Record<string, unknown> = {}): ConnectionConfig =>
  ({
    type: "remote-session",
    config: { agentId: "a1", sessionType: "serial", ...config },
  }) as ConnectionConfig;

beforeEach(() => {
  resetLocalEchoTargets();
  useAppStore.setState({ tabLocalEcho: {} });
});

describe("localEchoText", () => {
  it("shows typed text as it is", () => {
    expect(localEchoText("AT")).toBe("AT");
    expect(localEchoText("a\tb")).toBe("a\tb");
  });

  it("turns Enter into a new line", () => {
    expect(localEchoText("\r")).toBe("\r\n");
    expect(localEchoText("ATZ\r")).toBe("ATZ\r\n");
  });

  it("shows each pasted line end once, whatever its form", () => {
    expect(localEchoText("one\r\ntwo\nthree\rfour")).toBe("one\r\ntwo\r\nthree\r\nfour");
  });

  it("rubs a character out on Backspace or DEL", () => {
    expect(localEchoText("\x7f")).toBe("\b \b");
    expect(localEchoText("\b")).toBe("\b \b");
  });

  it("drops keys that are not text", () => {
    // Arrow keys (CSI and SS3), a focus report, Ctrl+C and Alt+x.
    expect(localEchoText("\x1b[A\x1bOB\x1b[I\x03\x1bx")).toBe("");
    // Bracketed-paste markers around text.
    expect(localEchoText("\x1b[200~hi\x1b[201~")).toBe("hi");
    expect(localEchoText("\x1b")).toBe("");
  });
});

describe("configuredLocalEcho", () => {
  it("is off unless a serial connection turns it on", () => {
    expect(configuredLocalEcho(serial())).toBe(false);
    expect(configuredLocalEcho(serial({ localEcho: true }))).toBe(true);
    expect(configuredLocalEcho(agentSerial({ localEcho: true }))).toBe(true);
    expect(
      configuredLocalEcho({ type: "ssh", config: { localEcho: true } } as ConnectionConfig)
    ).toBe(false);
  });

  it("knows direct and agent-hosted serial configs", () => {
    expect(isSerialConfig(serial())).toBe(true);
    expect(isSerialConfig(agentSerial())).toBe(true);
    expect(isSerialConfig({ type: "remote-session", config: { sessionType: "shell" } })).toBe(
      false
    );
    expect(isSerialConfig(undefined)).toBe(false);
  });
});

describe("the tab's switch", () => {
  it("starts from the connection's setting", () => {
    seedLocalEcho("t1", serial({ localEcho: true }));
    seedLocalEcho("t2", serial());
    expect(isLocalEchoOn("t1")).toBe(true);
    expect(isLocalEchoOn("t2")).toBe(false);
  });

  it("keeps a switched value across a reconnect's re-seed", () => {
    seedLocalEcho("t1", serial());
    toggleLocalEcho("t1");
    seedLocalEcho("t1", serial());
    expect(isLocalEchoOn("t1")).toBe(true);
  });

  it("leaves non-serial tabs alone", () => {
    seedLocalEcho("t1", { type: "local", config: {} } as ConnectionConfig);
    expect(useAppStore.getState().tabLocalEcho.t1).toBeUndefined();
  });
});

describe("echoLocalInput", () => {
  it("writes sent input to the tab's screen once while echo is on", () => {
    const write = vi.fn();
    registerLocalEchoTarget("t1", write);
    seedLocalEcho("t1", serial({ localEcho: true }));
    echoLocalInput("t1", "AT\r");
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith("AT\r\n");
  });

  it("writes nothing while echo is off", () => {
    const write = vi.fn();
    registerLocalEchoTarget("t1", write);
    seedLocalEcho("t1", serial());
    echoLocalInput("t1", "AT\r");
    expect(write).not.toHaveBeenCalled();
  });

  it("writes nothing for a key that shows no text", () => {
    const write = vi.fn();
    registerLocalEchoTarget("t1", write);
    seedLocalEcho("t1", serial({ localEcho: true }));
    echoLocalInput("t1", "\x1b[A");
    expect(write).not.toHaveBeenCalled();
  });

  it("stops writing once the terminal unregisters", () => {
    const write = vi.fn();
    const off = registerLocalEchoTarget("t1", write);
    seedLocalEcho("t1", serial({ localEcho: true }));
    off();
    echoLocalInput("t1", "x");
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps a newer terminal's target when an older one unregisters", () => {
    const older = vi.fn();
    const newer = vi.fn();
    const offOlder = registerLocalEchoTarget("t1", older);
    registerLocalEchoTarget("t1", newer);
    offOlder();
    seedLocalEcho("t1", serial({ localEcho: true }));
    echoLocalInput("t1", "x");
    expect(newer).toHaveBeenCalledWith("x");
    expect(older).not.toHaveBeenCalled();
  });
});
