/** The time of a monitor's newest reading, used to age a frozen View history (#9341). */
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { installClock } from "@/utils/clock";
import { useLastSampleAt } from "./useLastSampleAt";

let container: HTMLDivElement;
let root: Root;
let seen: number | null = null;
let now = 1_000;
let restore: () => void = () => {};

function Probe({ monitorKey, count }: { monitorKey: string | null; count: number }) {
  seen = useLastSampleAt(monitorKey, count);
  return null;
}

async function show(monitorKey: string | null, count: number): Promise<number | null> {
  await act(async () => root.render(<Probe monitorKey={monitorKey} count={count} />));
  return seen;
}

describe("useLastSampleAt (#9341)", () => {
  beforeEach(() => {
    now = 1_000;
    restore = installClock({ now: () => now });
    container = document.createElement("div");
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    restore();
  });

  it("is null before the first reading", async () => {
    expect(await show("m1", 0)).toBeNull();
  });

  it("stamps a reading when the count goes up, and holds while it stays", async () => {
    expect(await show("m1", 3)).toBe(1_000);
    now = 5_000;
    // A paused or stale monitor stops counting: the time holds.
    expect(await show("m1", 3)).toBe(1_000);
    expect(await show("m1", 4)).toBe(5_000);
  });

  it("starts over for another monitor", async () => {
    await show("m1", 3);
    now = 9_000;
    expect(await show("m2", 3)).toBe(9_000);
    expect(await show(null, 0)).toBeNull();
  });
});
