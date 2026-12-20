import { describe, it, expect } from "vitest";
import { OUTCOME_STATUS } from "./AgentSetupTabStrip";
import {
  SETUP_OUTCOME_HEADINGS,
  SETUP_OUTCOME_ICONS,
  type AgentSetupOutcomeKind,
} from "./agentSetupOutcomeIcons";
import { STATUS_ICON, STATUS_LABELS } from "./tabStatusIcons";
import { MEANING_ICONS } from "@/utils/meaningIcons";

/**
 * #8282: a failed or cancelled agent setup tab drew the ended wifi-off in its
 * tab while its notice drew the failure octagon or the stop glyph. Each
 * outcome now draws one icon: the tab mark's status for an outcome draws the
 * icon its notice draws, both read from `SETUP_OUTCOME_ICONS`.
 */
const OUTCOMES = Object.keys(SETUP_OUTCOME_ICONS) as AgentSetupOutcomeKind[];

describe("an agent setup tab's mark follows its outcome (#8282)", () => {
  it("draws the notice's icon for every outcome", () => {
    for (const outcome of OUTCOMES) {
      expect(STATUS_ICON[OUTCOME_STATUS[outcome]], outcome).toBe(SETUP_OUTCOME_ICONS[outcome]);
    }
  });

  it("a failure is the failure octagon, a cancel the stop glyph", () => {
    expect(SETUP_OUTCOME_ICONS.failed).toBe(MEANING_ICONS.failure);
    expect(SETUP_OUTCOME_ICONS.cancelled).toBe(MEANING_ICONS.stop);
    expect(OUTCOME_STATUS.failed).toBe("failed");
    expect(OUTCOME_STATUS.cancelled).toBe("cancelled");
  });

  it("no ended setup draws the dropped link's mark", () => {
    for (const outcome of OUTCOMES) {
      expect(OUTCOME_STATUS[outcome], outcome).not.toBe("disconnected");
      expect(OUTCOME_STATUS[outcome], outcome).not.toBe("exited");
    }
  });

  it("names a setup-only mark with its notice's heading", () => {
    for (const outcome of ["cancelled", "checking", "unknown"] as const) {
      expect(STATUS_LABELS[OUTCOME_STATUS[outcome]], outcome).toBe(SETUP_OUTCOME_HEADINGS[outcome]);
    }
  });
});
