/** Display helpers of the run history (#8435). */
import { describe, it, expect } from "vitest";
import type { NetworkToolRun } from "@/types/network";
import {
  RUN_PARAM_LABEL,
  runFailureReason,
  runLocationLabel,
  runParamLabel,
  runTargetHost,
} from "./runHistoryFormat";

const run: NetworkToolRun = {
  id: "r",
  tool: "ping",
  params: { host: "example.com" },
  runLocation: { kind: "thisComputer" },
  startedAt: "2026-09-26T10:00:00Z",
  endedAt: "2026-09-26T10:00:04Z",
  status: "error",
  summary: "",
  error: "DNS resolution failed for nope.invalid",
};

describe("runHistoryFormat", () => {
  it("gives a failed run the panel's heading as its reason", () => {
    expect(runFailureReason(run)).toBe("Host name not found");
    expect(runFailureReason({ ...run, tool: "dns-lookup" })).toBe("Name not found");
    expect(runFailureReason({ ...run, error: "Host unreachable: no route" })).toBe(
      "Host unreachable"
    );
  });

  it("keeps an unrecognised failure's own first line", () => {
    expect(runFailureReason({ ...run, error: "agent too old\nupdate it" })).toBe("agent too old");
  });

  it("has no reason for a run that did not fail or kept none", () => {
    expect(runFailureReason({ ...run, status: "completed" })).toBeNull();
    expect(runFailureReason({ ...run, error: undefined })).toBeNull();
  });

  it("labels parameters with the form's labels, else the key in words", () => {
    expect(runParamLabel("ping", "intervalMs")).toBe("Every (ms)");
    expect(runParamLabel("dns-lookup", "recordType")).toBe("Type");
    expect(runParamLabel("ping", "someNewKey")).toBe("Some new key");
    for (const labels of Object.values(RUN_PARAM_LABEL))
      for (const label of Object.values(labels)) expect(label).toMatch(/^[A-Z]/);
  });

  it("names this computer, a known agent, and a removed agent", () => {
    expect(runLocationLabel({ kind: "thisComputer" }, {})).toBe("This computer");
    expect(runLocationLabel({ kind: "agent", agentId: "a" }, { a: "Lab" })).toBe("Agent · Lab");
    expect(runLocationLabel({ kind: "agent", agentId: "a" }, {})).toBe("Removed agent");
  });

  it("reads the target host from host or hostname", () => {
    expect(runTargetHost(run)).toBe("example.com");
    expect(runTargetHost({ ...run, params: { hostname: " a.b " } })).toBe("a.b");
    expect(runTargetHost({ ...run, params: {} })).toBeUndefined();
  });
});
