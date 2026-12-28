/**
 * The shared "Clear session history" wording (#6810): the sidebar and
 * Settings ▸ Sessions both name how many sessions go and how many are pinned.
 */
import { describe, it, expect } from "vitest";
import { clearHistoryMessage, clearSessionHistoryMessage } from "./ClearSessionHistoryDialog";
import { clearNetworkToolHistoryMessage } from "../NetworkTools/ClearNetworkToolHistoryDialog";

describe("clearSessionHistoryMessage", () => {
  it("names the count and the pinned entries", () => {
    expect(clearSessionHistoryMessage(42, 3)).toBe(
      "Remove all 42 recorded sessions, including 3 pinned? This cannot be undone."
    );
  });

  it("leaves out the pinned part when nothing is pinned", () => {
    expect(clearSessionHistoryMessage(5, 0)).toBe(
      "Remove all 5 recorded sessions? This cannot be undone."
    );
  });

  it("uses the singular for one session", () => {
    expect(clearSessionHistoryMessage(1, 1)).toBe(
      "Remove 1 recorded session, including 1 pinned? This cannot be undone."
    );
  });
});

describe("clearHistoryMessage", () => {
  it("is the one wording every recent list clears with (#9780)", () => {
    const picks = { one: "recent pick", many: "recent picks" };
    expect(clearHistoryMessage(5, picks)).toBe("Remove all 5 recent picks? This cannot be undone.");
    expect(clearHistoryMessage(1, picks)).toBe("Remove 1 recent pick? This cannot be undone.");
  });
});

describe("clearNetworkToolHistoryMessage", () => {
  it("names one tool's runs", () => {
    expect(clearNetworkToolHistoryMessage(4, "ping")).toBe(
      "Remove all 4 recorded Ping run(s)? This cannot be undone."
    );
  });

  it("names every run and the HTTP monitor checks when no tool is given", () => {
    expect(clearNetworkToolHistoryMessage(12)).toBe(
      "Remove all 12 recorded network tool runs and the check history of every HTTP monitor? This cannot be undone."
    );
    expect(clearNetworkToolHistoryMessage(1)).toContain("the 1 recorded network tool run and");
    expect(clearNetworkToolHistoryMessage(0)).toBe(
      "Remove the check history of every HTTP monitor? This cannot be undone."
    );
  });
});
