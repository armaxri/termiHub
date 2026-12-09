import { describe, it, expect } from "vitest";
import type { UpdateChip } from "@/components/StatusBar/updateChipState";
import {
  appUpdateAttention,
  servicesAttentionTone,
  updateCount,
  updatesAvailableLabel,
} from "./attention";

const chip = (kind: UpdateChip["kind"], dot: UpdateChip["dot"]): UpdateChip => ({
  kind,
  label: "",
  title: "",
  dot,
  action: "showPopup",
});

describe("one attention vocabulary (#6901)", () => {
  it("counts updates in words", () => {
    expect(updateCount(1)).toBe("1 update");
    expect(updateCount(3)).toBe("3 updates");
    expect(updatesAvailableLabel(1)).toBe("1 update available");
    expect(updatesAvailableLabel(2)).toBe("2 updates available");
  });

  it("names the app update's dot by what is left to do", () => {
    expect(appUpdateAttention(null)).toBeNull();
    expect(appUpdateAttention(chip("available", "notice"))).toEqual({
      tone: "notice",
      label: "Update available",
    });
    expect(appUpdateAttention(chip("available", "error"))).toEqual({
      tone: "error",
      label: "Security update available",
    });
    expect(appUpdateAttention(chip("downloading", "notice"))?.label).toBe("Update downloading");
    expect(appUpdateAttention(chip("ready", "notice"))?.label).toBe("Restart to update");
  });

  it("puts no dot on a skipped version: it waits for nothing", () => {
    expect(appUpdateAttention(chip("skipped", null))).toBeNull();
  });

  it("gives Services red for an error and amber for what is in doubt or waits", () => {
    expect(servicesAttentionTone([])).toBeNull();
    expect(servicesAttentionTone(["notKnown"])).toBe("notice");
    expect(servicesAttentionTone(["waiting"])).toBe("notice");
    expect(servicesAttentionTone(["waiting", "error"])).toBe("error");
  });
});
