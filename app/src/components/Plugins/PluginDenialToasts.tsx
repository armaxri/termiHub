import { useEffect, useRef } from "react";
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { usePluginSandbox } from "@/store/usePluginSandbox";
import { EMPTY_SANDBOX_VIEW } from "@/store/pluginSandboxBridge";
import { DenialToastLimiter, type DenialToast } from "./denialToastLimiter";
import { clock } from "@/utils/clock";

/** The toast id of a plugin's denial toast: a newer one replaces it in place. */
export function denialToastId(pluginId: string): string {
  return `plugin-denial-${pluginId}`;
}

/**
 * Raise one denial toast (#8556). A blocked request is held back, not failed:
 * it takes the amber tone of every "Blocked" mark (`BLOCKED_TONE`) as a
 * warning, which stays until dismissed and lands in Recent notifications.
 * "Show plugin" opens the plugin's page, where its permissions are listed and
 * it can be switched off. One toast per plugin: a later one replaces it, so a
 * plugin that keeps being refused never fills the stack. It draws the Blocked
 * "no" sign, as every Blocked mark does, not the warning triangle (#8561).
 */
function show(t: DenialToast): void {
  toast.warning(t.title, {
    id: denialToastId(t.pluginId),
    description: t.description,
    testId: `plugin-denial-toast-${t.pluginId}`,
    glyph: "blocked",
    action: {
      label: "Show plugin",
      onClick: () => useAppStore.getState().selectPlugin(t.pluginId),
      testId: `plugin-denial-toast-show-${t.pluginId}`,
    },
  });
}

/**
 * Raises the rate-limited "Blocked a plugin request" toasts (#4188) from the
 * backend `plugin-sandbox` region: at most one per plugin per 30 s, later ones
 * folded into "Also blocked N more requests". Renders nothing; mount it once at
 * the app root.
 */
export function PluginDenialToasts() {
  const sandbox = usePluginSandbox();
  const plugins = useAppStore((s) => s.plugins);
  const limiter = useRef(new DenialToastLimiter());
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const names = useRef(new Map<string, string>());

  useEffect(() => {
    names.current = new Map(plugins.map((p) => [p.manifest.id, p.manifest.name]));
  }, [plugins]);

  useEffect(() => {
    // Nothing has arrived from the region yet: the first real view is the
    // baseline, so denials from before this window subscribed are not replayed.
    if (sandbox === EMPTY_SANDBOX_VIEW) return;
    const nameOf = (id: string) => names.current.get(id) ?? id;
    limiter.current.observe(sandbox, clock.now(), nameOf).forEach(show);
    // Surface denials folded into a window once it closes.
    const next = limiter.current.nextFlushAt();
    if (flushTimer.current) clock.clearTimeout(flushTimer.current);
    flushTimer.current =
      next === undefined
        ? null
        : clock.setTimeout(
            () => limiter.current.flush(clock.now(), nameOf).forEach(show),
            Math.max(0, next - clock.now())
          );
  }, [sandbox]);

  useEffect(
    () => () => {
      if (flushTimer.current) clock.clearTimeout(flushTimer.current);
    },
    []
  );

  return null;
}
