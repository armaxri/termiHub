import { describe, it, expect } from "vitest";
import type { ServiceModel } from "@/utils/serviceModel";
import { nextSeen, troubleKey, unseenTroubles } from "./servicesAttention";

const model = (id: string, health: ServiceModel["health"]): ServiceModel =>
  ({ id, health, nextSteps: [] }) as unknown as ServiceModel;

describe("acknowledging Services troubles (#7091)", () => {
  it("keys a trouble by service and health", () => {
    expect(troubleKey(model("a", "error"))).toBe("a:error");
  });

  it("acknowledges all that is shown while the view is open", () => {
    expect(nextSeen(["a:error", "b:notKnown"], [], true)).toEqual(["a:error", "b:notKnown"]);
  });

  it("forgets what recovered, so a failure that comes back is marked again", () => {
    expect(nextSeen(["b:notKnown"], ["a:error", "b:notKnown"], false)).toEqual(["b:notKnown"]);
    // The view is closed: a new failure is not acknowledged.
    expect(nextSeen(["a:error", "c:error"], ["a:error"], false)).toEqual(["a:error"]);
  });

  it("counts only what needs a look and was not seen", () => {
    const models = [
      model("a", "error"),
      model("b", "error"),
      model("c", "running"),
      model("d", "reconnecting"),
    ];
    expect(unseenTroubles(models, ["a:error"]).map((m) => m.id)).toEqual(["b"]);
    // A new kind of trouble on a seen service is news again.
    expect(unseenTroubles([model("a", "notKnown")], ["a:error"]).map((m) => m.id)).toEqual(["a"]);
  });
});
