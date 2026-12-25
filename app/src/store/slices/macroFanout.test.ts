import { describe, it, expect } from "vitest";
import { createTargetInjector, tallyMacroTargets, typedKeysResult } from "./macroFanout";

describe("createTargetInjector (#5818 slice 5)", () => {
  it("types into a target only while it is still connected", async () => {
    const seen: string[] = [];
    let connected = ["a", "b"];
    const inject = createTargetInjector(
      async (id, data) => {
        seen.push(`${id}:${data}`);
        return true;
      },
      (id) => connected.includes(id)
    );
    expect(await inject("a", "1")).toBe(true);
    expect(await inject("b", "1")).toBe(true);
    connected = ["a"];
    expect(await inject("b", "2")).toBe(false);
    expect(seen).toEqual(["a:1", "b:1"]);
  });

  it("treats a rejected injection or a missing injector as stopped input", async () => {
    const throwing = createTargetInjector(
      async () => {
        throw new Error("gone");
      },
      () => true
    );
    expect(await throwing("a", "x")).toBe(false);
    expect(await createTargetInjector(null, () => true)("a", "x")).toBe(false);
  });
});

describe("tallyMacroTargets (#5818 slice 5)", () => {
  const done = (tabId: string, stepsPlayed = 2) => ({
    tabId,
    status: "completed" as const,
    stepsPlayed,
  });

  it("completes when every target typed the whole macro", () => {
    expect(tallyMacroTargets([done("a"), done("b")])).toEqual({
      status: "completed",
      delivered: 2,
      dropped: 0,
      stepsPlayed: 2,
    });
  });

  it("stays completed when one target dropped and others finished", () => {
    const t = tallyMacroTargets([done("a"), { tabId: "b", status: "error", stepsPlayed: 1 }]);
    expect(t).toMatchObject({ status: "completed", delivered: 1, dropped: 1 });
  });

  it("is an error only when every target dropped", () => {
    const t = tallyMacroTargets([
      { tabId: "a", status: "error", stepsPlayed: 0 },
      { tabId: "b", status: "error", stepsPlayed: 1 },
    ]);
    expect(t).toMatchObject({ status: "error", delivered: 0, dropped: 2, stepsPlayed: 1 });
  });

  it("is canceled when a target was stopped or never started", () => {
    expect(
      tallyMacroTargets([done("a"), { tabId: "b", status: "cancelled", stepsPlayed: 1 }]).status
    ).toBe("cancelled");
    expect(
      tallyMacroTargets([done("a"), { tabId: "b", status: undefined, stepsPlayed: 0 }]).status
    ).toBe("cancelled");
  });
});

describe("typedKeysResult (#8583)", () => {
  it("is a disconnected failure after the parts it typed when the terminal stopped accepting input", () => {
    expect(typedKeysResult("error", { stepsPlayed: 2 }, 5)).toEqual({
      status: "failed",
      stepsCompleted: 0,
      error: "The terminal stopped accepting input",
      failure: { kind: "disconnected", typed: 2, total: 5 },
    });
  });

  it("completes, and is canceled when stopped or never started", () => {
    expect(typedKeysResult("completed", { stepsPlayed: 5 }, 5)).toEqual({
      status: "completed",
      stepsCompleted: 5,
    });
    expect(typedKeysResult("cancelled", { stepsPlayed: 1 }, 5).status).toBe("cancelled");
    expect(typedKeysResult(undefined, { stepsPlayed: 0 }, 5).status).toBe("cancelled");
  });
});
