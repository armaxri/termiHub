import { describe, expect, it, vi } from "vitest";
import { createServiceRowRuns } from "./serviceRowRun";

describe("createServiceRowRuns (#9580)", () => {
  it("runs the registered run control of a row, and says when it has none", () => {
    const runs = createServiceRowRuns();
    const run = vi.fn();
    expect(runs.has("tunnel:a")).toBe(false);
    expect(runs.run("tunnel:a")).toBe(false);
    const unregister = runs.register("tunnel:a", run);
    expect(runs.has("tunnel:a")).toBe(true);
    expect(runs.run("tunnel:a")).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    unregister();
    expect(runs.has("tunnel:a")).toBe(false);
  });

  it("keeps a newer registration when an older one unregisters", () => {
    const runs = createServiceRowRuns();
    const older = vi.fn();
    const newer = vi.fn();
    const unregisterOlder = runs.register("fileServer:a", older);
    runs.register("fileServer:a", newer);
    unregisterOlder();
    runs.run("fileServer:a");
    expect(newer).toHaveBeenCalledTimes(1);
    expect(older).not.toHaveBeenCalled();
  });
});
