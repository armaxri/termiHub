/**
 * Transport-specific drop wording (#5619, #5660): serial never mentions an
 * agent or a shell, a dropped link is never "[Process exited]", and a real
 * process exit still is.
 */
import { describe, it, expect } from "vitest";
import {
  dropTransportOf,
  formatClock,
  reconnectDetailFor,
  reconnectHeadingFor,
  reconnectStatusFor,
  reconnectTargetOf,
  reconnectedMarker,
  resumedMarker,
  sessionEndSeparator,
} from "./dropCopy";
import { reconnectingHeading } from "@/utils/reconnectStatus";

const AT = new Date(2026, 10, 13, 9, 5, 7);

describe("dropTransportOf", () => {
  it("classifies direct, agent and unknown connections", () => {
    expect(dropTransportOf({ sessionType: "serial", viaAgent: false })).toBe("serial");
    expect(dropTransportOf({ sessionType: "ssh", viaAgent: false })).toBe("ssh");
    expect(dropTransportOf({ sessionType: "telnet", viaAgent: false })).toBe("telnet");
    expect(dropTransportOf({ sessionType: "serial", viaAgent: true })).toBe("agent");
    expect(dropTransportOf({ sessionType: "local", viaAgent: false })).toBe("other");
    expect(dropTransportOf(undefined)).toBe("other");
  });
});

describe("reconnect strip copy", () => {
  it("never mentions an agent or a shell for a serial device", () => {
    const text = [
      reconnectHeadingFor("serial"),
      reconnectStatusFor("serial"),
      reconnectDetailFor("serial", "/dev/ttyUSB0"),
      reconnectDetailFor("serial"),
    ].join(" ");
    expect(text).not.toMatch(/agent|shell/i);
    expect(text).toContain("Device disconnected");
    expect(reconnectDetailFor("serial", "/dev/ttyUSB0")).toContain("/dev/ttyUSB0");
  });

  it("names the termiHub remote agent, never a bare 'agent', for SSH", () => {
    // The first clause of the strip's one-sentence note (#8040).
    expect(reconnectDetailFor("ssh")).toBe("Running programs are lost");
    expect(reconnectDetailFor("ssh")).not.toMatch(/agent/i);
    expect(reconnectDetailFor("agent")).toContain("termiHub remote agent");
  });

  it("says the telnet connection was closed", () => {
    expect(reconnectHeadingFor("telnet")).toBe("Connection closed — reconnecting…");
    expect(reconnectDetailFor("telnet")).not.toMatch(/agent/i);
  });

  it("keeps every note clause to one short clause, no sentence of its own (#8040)", () => {
    for (const transport of ["serial", "ssh", "telnet", "agent", "other"] as const) {
      const lead = reconnectDetailFor(transport, "/dev/ttyUSB0");
      expect(lead, transport).not.toMatch(/[.;]/);
      expect(lead.length, transport).toBeLessThanOrEqual(70);
    }
  });

  it("keeps the shared heading for SSH and agent drops of an unknown target", () => {
    expect(reconnectHeadingFor("ssh")).toBe("Reconnecting…");
    expect(reconnectHeadingFor("agent")).toBe("Reconnecting…");
  });

  it("names the target through the one reconnecting helper (#9782)", () => {
    expect(reconnectHeadingFor("ssh", undefined, "db.example")).toBe(
      reconnectingHeading("db.example")
    );
    expect(reconnectHeadingFor("agent", "lost", "build-box")).toBe("Reconnecting to build-box…");
    // A known cause still leads (#5831).
    expect(reconnectHeadingFor("ssh", "server", "db.example")).toBe(
      "Server closed the connection — reconnecting…"
    );
  });

  it("picks what the strip names: the host, the device, the agent of a shell, else the tab", () => {
    expect(reconnectTargetOf({ sessionType: "ssh", viaAgent: false, target: "db" }, "t")).toBe(
      "db"
    );
    expect(
      reconnectTargetOf({ sessionType: "serial", viaAgent: false, target: "/dev/ttyUSB0" }, "t")
    ).toBe("ttyUSB0");
    expect(
      reconnectTargetOf({ sessionType: "local", viaAgent: true, target: "zsh" }, "t", "build-box")
    ).toBe("build-box");
    expect(reconnectTargetOf({ sessionType: "ssh", viaAgent: false }, "My tab")).toBe("My tab");
    expect(reconnectTargetOf(undefined, undefined)).toBeUndefined();
  });
});

describe("scrollback separators", () => {
  it("formats the time as hh:mm:ss", () => {
    expect(formatClock(AT)).toBe("09:05:07");
  });

  it("writes a connection-lost line for a dropped network link", () => {
    for (const transport of ["ssh", "telnet", "agent"] as const) {
      expect(sessionEndSeparator({ transport, exitCode: null, reason: "dropped", at: AT })).toBe(
        "— connection lost 09:05:07 —"
      );
    }
  });

  it("writes a closed-by-server line when an SSH / Telnet server closed the link (#5696)", () => {
    for (const transport of ["ssh", "telnet"] as const) {
      expect(
        sessionEndSeparator({
          transport,
          exitCode: null,
          reason: "dropped",
          at: AT,
          endCause: "remote_closed",
        })
      ).toBe("— connection closed by server 09:05:07 —");
    }
  });

  it("keeps connection lost for an I/O error, a timeout or an unknown cause (#5696)", () => {
    for (const endCause of ["io_error", "timeout", null] as const) {
      expect(
        sessionEndSeparator({
          transport: "telnet",
          exitCode: null,
          reason: "dropped",
          at: AT,
          endCause,
        })
      ).toBe("— connection lost 09:05:07 —");
    }
  });

  it("writes closed-by-server for a server close on an agent-hosted session (#5732)", () => {
    expect(
      sessionEndSeparator({
        transport: "agent",
        exitCode: null,
        reason: "dropped",
        at: AT,
        endCause: "remote_closed",
      })
    ).toBe("— connection closed by server 09:05:07 —");
  });

  it("keeps connection lost for a lost agent link without a cause (#5732)", () => {
    for (const endCause of ["io_error", "timeout", null, undefined] as const) {
      expect(
        sessionEndSeparator({
          transport: "agent",
          exitCode: null,
          reason: "dropped",
          at: AT,
          endCause,
        })
      ).toBe("— connection lost 09:05:07 —");
    }
  });

  it("writes device disconnected for a serial device gone on an agent (#5783)", () => {
    expect(
      sessionEndSeparator({
        transport: "agent",
        exitCode: null,
        reason: "dropped",
        at: AT,
        endCause: "device_gone",
      })
    ).toBe("— device disconnected 09:05:07 —");
  });

  it("does not let a remote close reword a serial unplug (#5696)", () => {
    const at = AT;
    expect(
      sessionEndSeparator({
        transport: "serial",
        exitCode: null,
        reason: "dropped",
        at,
        endCause: "remote_closed",
      })
    ).toBe("— device disconnected 09:05:07 —");
  });

  it("writes a device-disconnected line for an unplugged serial device", () => {
    expect(
      sessionEndSeparator({ transport: "serial", exitCode: null, reason: "dropped", at: AT })
    ).toBe("— device disconnected 09:05:07 —");
  });

  it("keeps [Process exited] for real process exits", () => {
    expect(
      sessionEndSeparator({ transport: "other", exitCode: null, reason: "dropped", at: AT })
    ).toBe("[Process exited]");
    expect(sessionEndSeparator({ transport: "ssh", exitCode: 0, reason: "clean", at: AT })).toBe(
      "[Process exited with code 0]"
    );
    expect(sessionEndSeparator({ transport: "ssh", exitCode: 2, reason: "dropped", at: AT })).toBe(
      "[Process exited with code 2]"
    );
  });

  it("writes [Process exited with code N] for a shell the user exited on an agent (#5742)", () => {
    expect(sessionEndSeparator({ transport: "agent", exitCode: 0, reason: "clean", at: AT })).toBe(
      "[Process exited with code 0]"
    );
    expect(
      sessionEndSeparator({ transport: "agent", exitCode: 3, reason: "dropped", at: AT })
    ).toBe("[Process exited with code 3]");
  });

  it("marks a reconnect with the time", () => {
    // #5831: it says what the new session lost, per transport.
    expect(reconnectedMarker(AT, "serial")).toBe("— reconnected 09:05:07 —");
    expect(reconnectedMarker(AT, "ssh")).toBe(
      "— reconnected 09:05:07 — new remote shell; running programs were lost"
    );
    expect(reconnectedMarker(AT, "telnet")).toBe(
      "— reconnected 09:05:07 — new telnet session; the remote state was not restored"
    );
    // #5955: a local process is restarted, not reconnected.
    expect(reconnectedMarker(AT)).toBe("— restarted 09:05:07 —");
    expect(reconnectedMarker(AT, "other")).not.toContain("reconnected");
  });

  it("names a new agent session a new remote shell, like SSH (#5953)", () => {
    expect(reconnectedMarker(AT, "agent")).toBe(
      "— reconnected 09:05:07 — new remote shell; running programs were lost"
    );
  });

  it("says the user ended a link session, not that it was lost (#5959)", () => {
    for (const transport of ["agent", "ssh", "telnet", "serial"] as const) {
      expect(sessionEndSeparator({ transport, exitCode: null, reason: "killed", at: AT })).toBe(
        "— disconnected by you 09:05:07 —"
      );
    }
    // A local process the user ended reads like its "End session" item (#7077).
    expect(
      sessionEndSeparator({ transport: "other", exitCode: null, reason: "killed", at: AT })
    ).toBe("— ended by you 09:05:07 —");
  });

  describe("the reconnect marker follows how the previous session ended (#7077)", () => {
    const LINK = ["server", "timeout", "network", "device", "lost"] as const;
    const USER = ["user", "ended", "shellEnded", "exited"] as const;
    const LOST: Record<"ssh" | "agent" | "telnet", string> = {
      ssh: "— reconnected 09:05:07 — new remote shell; running programs were lost",
      agent: "— reconnected 09:05:07 — new remote shell; running programs were lost",
      telnet: "— reconnected 09:05:07 — new telnet session; the remote state was not restored",
    };

    for (const transport of ["ssh", "agent", "telnet"] as const) {
      for (const end of LINK) {
        it(`${transport} after ${end}: running programs were lost`, () => {
          expect(reconnectedMarker(AT, transport, end)).toBe(LOST[transport]);
        });
      }
      for (const end of USER) {
        it(`${transport} after ${end}: a plain new-session marker`, () => {
          expect(reconnectedMarker(AT, transport, end)).toBe("— new session 09:05:07 —");
        });
      }
      it(`${transport} with no known end keeps the lost-programs line`, () => {
        expect(reconnectedMarker(AT, transport, undefined)).toBe(LOST[transport]);
      });
    }

    for (const end of [...LINK, ...USER, undefined]) {
      it(`serial after ${end ?? "unknown"} reads reconnected; local reads restarted`, () => {
        expect(reconnectedMarker(AT, "serial", end)).toBe("— reconnected 09:05:07 —");
        expect(reconnectedMarker(AT, "other", end)).toBe("— restarted 09:05:07 —");
      });
    }
  });

  it("says an agent session that was re-attached was resumed (#5953)", () => {
    expect(resumedMarker(AT)).toBe("— reconnected 09:05:07 — session resumed —");
  });
});
