/**
 * The per-tab terminal options taken from a connection (#7132).
 */
import { describe, it, expect } from "vitest";
import type { TerminalOptions } from "@/types/terminal";
import { hasTabTerminalOptions, tabTerminalOptionsFrom } from "./tabTerminalOptions";

const HIGHLIGHTING = { override: "always-on" as const, additionalRules: [] };

describe("tabTerminalOptionsFrom", () => {
  it("copies every per-tab option the terminal reads", () => {
    const options: TerminalOptions = {
      fontFamily: "Fira Code",
      fontSize: 15,
      lineHeight: 1.4,
      scrollbackBuffer: 5000,
      cursorStyle: "bar",
      cursorBlink: false,
      lineEnding: "crlf",
      logToFile: true,
      logTimestamps: true,
      syntaxHighlighting: HIGHLIGHTING,
    };
    expect(tabTerminalOptionsFrom(options)).toEqual(options);
  });

  it("leaves out horizontal scrolling and color, which the store tracks per tab", () => {
    expect(
      tabTerminalOptionsFrom({ horizontalScrolling: true, color: "#ff0000", fontSize: 12 })
    ).toEqual({ fontSize: 12 });
  });

  it("keeps explicit false values", () => {
    expect(tabTerminalOptionsFrom({ logToFile: false, cursorBlink: false })).toEqual({
      logToFile: false,
      cursorBlink: false,
    });
  });

  it("drops unset values and an empty font family", () => {
    const options = {
      fontFamily: "",
      fontSize: undefined,
      lineEnding: null,
    } as unknown as TerminalOptions;
    expect(tabTerminalOptionsFrom(options)).toEqual({});
  });

  it("returns no options for a connection without any", () => {
    expect(tabTerminalOptionsFrom(undefined)).toEqual({});
    expect(tabTerminalOptionsFrom(null)).toEqual({});
  });
});

describe("hasTabTerminalOptions", () => {
  it("is true only when an option is set", () => {
    expect(hasTabTerminalOptions({ logToFile: false })).toBe(true);
    expect(hasTabTerminalOptions({})).toBe(false);
    expect(hasTabTerminalOptions(undefined)).toBe(false);
  });
});
