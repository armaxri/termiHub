import { describe, it, expect } from "vitest";
import { serialFramingSummary, settingsGroupSummary } from "./settingsGroupSummary";

describe("serial line settings summary (#9105)", () => {
  it("names 8-N-1 with no flow control as the usual setting", () => {
    expect(
      serialFramingSummary({ dataBits: "8", parity: "none", stopBits: "1", flowControl: "none" })
    ).toBe("8-N-1, no flow control (the usual setting)");
  });

  it("falls back to the backend defaults for missing values", () => {
    expect(serialFramingSummary({})).toBe("8-N-1, no flow control (the usual setting)");
  });

  it("reads numeric values from older saved connections", () => {
    expect(
      serialFramingSummary({ dataBits: 7, parity: "even", stopBits: 2, flowControl: "hardware" })
    ).toBe("7-E-2, hardware flow control (RTS/CTS)");
  });

  it("shows other framing with its flow control", () => {
    expect(
      serialFramingSummary({ dataBits: "8", parity: "odd", stopBits: "1", flowControl: "software" })
    ).toBe("8-O-1, software flow control (XON/XOFF)");
    expect(serialFramingSummary({ flowControl: "hardware" })).toBe(
      "8-N-1, hardware flow control (RTS/CTS)"
    );
  });

  it("only the serial line settings group has a summary", () => {
    expect(settingsGroupSummary("lineSettings", {})).toBe(
      "8-N-1, no flow control (the usual setting)"
    );
    expect(settingsGroupSummary("advanced", {})).toBeUndefined();
  });
});
