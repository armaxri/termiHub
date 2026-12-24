import { describe, it, expect } from "vitest";
import React from "react";
import { inKeyOrder, problemsFirstKeys } from "./serviceRowOrder";

const row = (key: string, problem = false, child = false) => ({ key, problem, child });

describe("problemsFirstKeys (#8420)", () => {
  it("puts the rows that need a look first, the rest in their order", () => {
    expect(problemsFirstKeys([row("a"), row("b", true), row("c"), row("d", true)])).toEqual([
      "b",
      "d",
      "a",
      "c",
    ]);
  });

  it("moves a row with its companion, for a problem in either", () => {
    expect(
      problemsFirstKeys([row("a"), row("pair"), row("hop", true, true), row("c", true)])
    ).toEqual(["pair", "hop", "c", "a"]);
  });

  it("keeps the order when nothing needs a look", () => {
    expect(problemsFirstKeys([row("a"), row("b"), row("c")])).toEqual(["a", "b", "c"]);
  });
});

describe("inKeyOrder", () => {
  it("orders elements by their keys, unknown ones last", () => {
    const el = (key: string) => React.createElement("div", { key });
    const out = inKeyOrder([el("a"), el("x"), el("b")], ["b", "a"]);
    expect(out.map((e) => e.key)).toEqual(["b", "a", "x"]);
  });
});
