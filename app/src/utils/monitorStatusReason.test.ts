import { describe, it, expect } from "vitest";
import {
  monitorStartFailureText,
  isMonitorUnsupported,
  monitorOfflineLabel,
  monitorOfflineReasonText,
  monitorUnsupportedTooltip,
} from "./monitorStatusReason";

describe("monitorOfflineReasonText (#3301)", () => {
  it("says the remote output is unreadable for a parse failure", () => {
    expect(monitorOfflineReasonText("parse")).toBe("remote output unreadable");
  });

  it("says the connection was lost for a transport failure", () => {
    expect(monitorOfflineReasonText("transport")).toBe("connection lost");
  });

  it("says no data arrived from the agent for a silent agent", () => {
    expect(monitorOfflineReasonText("silent")).toBe("no data from agent");
  });

  it("says monitoring is not supported for a host with no stats source (#5471)", () => {
    expect(monitorOfflineReasonText("unsupported")).toBe("monitoring unavailable on this host");
  });

  it("falls back to connection lost when no reason is known", () => {
    expect(monitorOfflineReasonText(null)).toBe("connection lost");
    expect(monitorOfflineReasonText(undefined)).toBe("connection lost");
  });
});

describe("monitorOfflineLabel (#3301)", () => {
  it("prefixes the reason with Offline", () => {
    expect(monitorOfflineLabel("parse")).toBe("Offline — remote output unreadable");
    expect(monitorOfflineLabel(null)).toBe("Offline — connection lost");
  });

  it("does not call an unsupported host offline (#5471)", () => {
    expect(monitorOfflineLabel("unsupported")).toBe("Monitoring unavailable on this host");
  });
});

describe("isMonitorUnsupported / monitorUnsupportedTooltip (#5628)", () => {
  it("treats only an unsupported host as a permanent capability state", () => {
    expect(isMonitorUnsupported("offline", "unsupported")).toBe(true);
    expect(isMonitorUnsupported("offline", "transport")).toBe(false);
    expect(isMonitorUnsupported("live", "unsupported")).toBe(false);
  });

  it("explains why in the tooltip", () => {
    expect(monitorUnsupportedTooltip()).toMatch(/POSIX sh/);
  });
});

describe("monitorStartFailureText (#8336)", () => {
  it("names a refused sign-in by the typed code or the message", () => {
    expect(monitorStartFailureText("[thub-code:auth_failed] nope")).toBe("sign-in refused");
    expect(monitorStartFailureText("Permission denied (publickey)")).toBe("sign-in refused");
  });

  it("names a missing command channel", () => {
    expect(monitorStartFailureText("cannot open exec channel: administratively prohibited")).toBe(
      "no command channel"
    );
  });

  it("names a timeout and a refused connection", () => {
    expect(monitorStartFailureText("connect timed out after 10s")).toBe("timed out");
    expect(monitorStartFailureText("Connection refused (os error 61)")).toBe("connection refused");
  });

  it("falls back to a plain phrase for anything else", () => {
    expect(monitorStartFailureText("boom")).toBe("could not start");
    expect(monitorStartFailureText(new Error("weird"))).toBe("could not start");
  });
});
