import { describe, expect, it } from "vitest";
import { inShownOrder } from "./serviceOrder";

const named = (...names: string[]) => names.map((name) => ({ name }));

describe("inShownOrder (#9278)", () => {
  it("shows a list the user never ordered by name, numbers as numbers", () => {
    const list = named("Zulu", "Build 10", "alpha", "build 2");
    expect(inShownOrder(list, undefined).map((i) => i.name)).toEqual([
      "alpha",
      "build 2",
      "Build 10",
      "Zulu",
    ]);
    expect(inShownOrder(list, false).map((i) => i.name)[0]).toBe("alpha");
  });

  it("keeps the stored order once the user has given one", () => {
    const list = named("Zulu", "alpha");
    expect(inShownOrder(list, true).map((i) => i.name)).toEqual(["Zulu", "alpha"]);
  });

  it("never changes the list it is given", () => {
    const list = named("b", "a");
    inShownOrder(list, false);
    expect(list.map((i) => i.name)).toEqual(["b", "a"]);
  });
});
