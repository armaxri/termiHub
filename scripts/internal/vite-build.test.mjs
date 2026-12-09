// @vitest-environment node
import { describe, it, expect } from "vitest";
import { COVERAGE_ENV } from "./vite-coverage-plugin.mjs";
import { BUILD_HEAP_MB, COVERAGE_BUILD_HEAP_MB, viteHeapMb } from "./vite-build.mjs";

describe("viteHeapMb", () => {
  it("uses the normal build heap unless coverage is on", () => {
    expect(viteHeapMb({})).toBe(BUILD_HEAP_MB);
    expect(viteHeapMb({ [COVERAGE_ENV]: "0" })).toBe(BUILD_HEAP_MB);
  });

  it("gives an instrumented coverage build the larger heap", () => {
    expect(viteHeapMb({ [COVERAGE_ENV]: "1" })).toBe(COVERAGE_BUILD_HEAP_MB);
    expect(COVERAGE_BUILD_HEAP_MB).toBeGreaterThan(BUILD_HEAP_MB);
  });
});
