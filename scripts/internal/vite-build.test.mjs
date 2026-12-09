// @vitest-environment node
import { describe, it, expect } from "vitest";
import { COVERAGE_ENV } from "./vite-coverage-plugin.mjs";
import { BUILD_HEAP_MB, viteHeapMb } from "./vite-build.mjs";

describe("viteHeapMb", () => {
  it("gives every build the same 4 GB heap", () => {
    expect(BUILD_HEAP_MB).toBe(4096);
    expect(viteHeapMb()).toBe(BUILD_HEAP_MB);
  });

  it("does not raise the heap for a coverage build (#7223)", () => {
    const saved = process.env[COVERAGE_ENV];
    process.env[COVERAGE_ENV] = "1";
    try {
      expect(viteHeapMb()).toBe(BUILD_HEAP_MB);
    } finally {
      if (saved === undefined) delete process.env[COVERAGE_ENV];
      else process.env[COVERAGE_ENV] = saved;
    }
  });
});
