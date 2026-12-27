import { describe, it, expect } from "vitest";
import { sessionChipStateWord, withSessionChipState } from "./sessionChipState";
import { STATUS_LABELS } from "@/components/Terminal/tabStatusIcons";
import { remoteDesktopTabMark } from "./tabStatus";

describe("sessionChipStateWord (#9387)", () => {
  it("is nothing while the session is live", () => {
    expect(sessionChipStateWord(undefined)).toBeUndefined();
    expect(sessionChipStateWord({ status: "connected" })).toBeUndefined();
    expect(sessionChipStateWord({ status: "starting" })).toBeUndefined();
  });

  it("is the mark's name when it has one, else its status's word", () => {
    expect(sessionChipStateWord({ status: "connecting", label: "Reconnecting" })).toBe(
      "Reconnecting"
    );
    expect(sessionChipStateWord({ status: "failed" })).toBe(STATUS_LABELS.failed);
    expect(sessionChipStateWord({ status: "disconnected" })).toBe(STATUS_LABELS.disconnected);
    expect(sessionChipStateWord({ status: "exited" })).toBe(STATUS_LABELS.exited);
  });

  it("names a reconnecting remote desktop as its tab does", () => {
    expect(sessionChipStateWord(remoteDesktopTabMark("reconnecting"))).toBe("Reconnecting");
    expect(sessionChipStateWord(remoteDesktopTabMark("active"))).toBeUndefined();
  });
});

describe("withSessionChipState (#9387)", () => {
  const chip = { label: "Telnet: h:23", tooltip: "Telnet h:23" };

  it("leaves a live chip alone", () => {
    expect(withSessionChipState(chip, undefined)).toEqual({ ...chip, down: false });
  });

  it("appends the state, leads the tooltip with it, and marks the chip down", () => {
    expect(withSessionChipState(chip, "Session ended")).toEqual({
      label: "Telnet: h:23 · Session ended",
      tooltip: "Session ended\nTelnet h:23",
      down: true,
    });
  });
});
