import { useEffect, useState } from "react";
import { clock } from "@/utils/clock";

/** When a monitor's newest reading arrived, as tracked by {@link useLastSampleAt}. */
interface LastSample {
  key: string | null;
  sampleCount: number;
  at: number | null;
}

/**
 * The wall-clock time (ms) the active monitor's newest reading arrived (#9341),
 * or `null` before it has one. A sample carries no timestamp, so the time is
 * taken when its `sampleCount` goes up; a paused or stale monitor stops
 * counting, so the time holds and View history can say how old its last
 * reading is instead of "now". A monitor already frozen when this mounts is
 * dated from the mount, the earliest moment its reading was seen here.
 */
export function useLastSampleAt(key: string | null, sampleCount: number): number | null {
  const [last, setLast] = useState<LastSample>({ key: null, sampleCount: 0, at: null });
  useEffect(() => {
    setLast((prev) => {
      if (prev.key === key && prev.sampleCount === sampleCount) return prev;
      return { key, sampleCount, at: key != null && sampleCount > 0 ? clock.now() : null };
    });
  }, [key, sampleCount]);
  return last.key === key ? last.at : null;
}
