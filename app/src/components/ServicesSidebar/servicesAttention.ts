import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useAppStore } from "@/store/appStore";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { servicesBadge, type CountAttention } from "@/utils/attention";
import type { ServiceModel } from "@/utils/serviceModel";
import { needsLook } from "@/utils/serviceRows";
import { useServiceEntries } from "./useServiceEntries";

interface ServicesSeen {
  /** The troubles the user saw in the Services view, as `id:health`. */
  seen: string[];
  setSeen: (seen: string[]) => void;
}

/**
 * What needs a look in Services that the user already saw (#7091). Opening the
 * Services view acknowledges what it shows, so the activity-bar badge goes, as
 * the Network tools badge goes once the monitor is opened (#6829).
 */
export const useServicesSeen = create<ServicesSeen>((set) => ({
  seen: [],
  setSeen: (seen) => set({ seen }),
}));

/** One trouble of one service: a new kind of trouble is news again. */
export const troubleKey = ({ id, health }: Pick<ServiceModel, "id" | "health">): string =>
  `${id}:${health}`;

/**
 * What stays acknowledged: all that is shown while the view is open, else
 * only what still needs a look, so a failure that comes back is marked again.
 */
export function nextSeen(
  troubles: readonly string[],
  seen: readonly string[],
  viewing: boolean
): string[] {
  return viewing ? [...troubles] : seen.filter((key) => troubles.includes(key));
}

/** The services that need a look and were not seen yet. */
export function unseenTroubles(
  models: readonly ServiceModel[],
  seen: readonly string[]
): ServiceModel[] {
  return models.filter((model) => needsLook(model) && !seen.includes(troubleKey(model)));
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((key, i) => key === b[i]);

/**
 * The Services activity-bar badge (#7091): the services in error, not
 * reachable or waiting that the user has not seen in the Services view. It
 * goes when they recover or the user opens the view.
 */
export function useServicesAttention(): CountAttention | null {
  const { entries } = useServiceEntries(false);
  const viewing = useAppStore((s) => s.sidebarView === "services" && sidebarShown(s));
  const seen = useServicesSeen((s) => s.seen);
  const setSeen = useServicesSeen((s) => s.setSeen);
  const troubles = useMemo(
    () =>
      unseenTroubles(
        entries.map((entry) => entry.model),
        []
      ),
    [entries]
  );

  useEffect(() => {
    const next = nextSeen(troubles.map(troubleKey), seen, viewing);
    if (!same(next, seen)) setSeen(next);
  }, [troubles, seen, viewing, setSeen]);

  return useMemo(
    () => (viewing ? null : servicesBadge(unseenTroubles(troubles, seen))),
    [troubles, seen, viewing]
  );
}
