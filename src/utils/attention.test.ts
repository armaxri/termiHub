import { describe, it, expect } from "vitest";
import type { UpdateChip } from "@/components/StatusBar/updateChipState";
import {
  appUpdateAttention,
  serviceLookLabels,
  servicesAttentionTone,
  servicesBadge,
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

  it("gives a reconnecting tunnel the amber dot, too (#7091)", () => {
    expect(servicesAttentionTone(["reconnecting"])).toBe("notice");
    expect(servicesAttentionTone(["reconnecting", "error"])).toBe("error");
  });
});

describe("the Services badge (#7091)", () => {
  const model = (health: string, state = "failed") => ({ health, state }) as never;

  it("has none when nothing needs a look", () => {
    expect(servicesBadge([])).toBeNull();
  });

  it("counts errors in red and says them", () => {
    expect(servicesBadge([model("error"), model("error"), model("error")])).toEqual({
      count: 3,
      tone: "error",
      label: "3 errors",
    });
  });

  it("counts what is in doubt or waits in amber, the most urgent first", () => {
    expect(servicesBadge([model("notKnown")])).toEqual({
      count: 1,
      tone: "notice",
      label: "1 not reachable",
    });
    const mixed = [model("waiting"), model("notKnown"), model("error")];
    expect(servicesBadge(mixed)?.tone).toBe("error");
    expect(servicesBadge(mixed)?.label).toBe("1 error, 1 not reachable, 1 waiting");
    expect(serviceLookLabels(mixed)).toEqual(["1 error", "1 not reachable", "1 waiting"]);
  });
});
