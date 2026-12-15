import { useEffect, useRef } from "react";

import { useAppStore } from "@/store/appStore";
import { currentSettingsView, DEFAULT_SETTINGS_VIEW } from "@/store/settingsBridge";
import type { AppSettings } from "@/types/connection";
import { clock } from "@/utils/clock";
import { normalizeInterfaceZoom, zoomToSetting } from "@/utils/interfaceZoom";
import { applyReduceMotionAttribute, resolveReduceMotion } from "@/utils/reduceMotion";

/** How long zoom shortcuts settle before the level is saved. */
export const ZOOM_PERSIST_DELAY_MS = 400;

/**
 * Apply the Settings ▸ Accessibility choices that act on the whole window
 * (#6550): the Reduce motion override (as `data-reduce-motion` on `<html>`) and
 * the persisted interface zoom.
 */
export function useAccessibilityPreferences(settings: AppSettings): void {
  const reduceMotion = resolveReduceMotion(settings);
  useEffect(() => {
    applyReduceMotionAttribute(reduceMotion);
  }, [reduceMotion]);

  useInterfaceZoomSetting(settings.interfaceZoom);
}

/**
 * Keep the runtime zoom (`zoomLevel`, changed at once by the zoom shortcuts) and
 * the persisted `interfaceZoom` setting in step. A saved or edited setting
 * moves the zoom; a shortcut's new level is saved once the presses settle.
 */
function useInterfaceZoomSetting(interfaceZoom: number | undefined): void {
  const persisted = normalizeInterfaceZoom(interfaceZoom);
  const zoomLevel = useAppStore((s) => s.zoomLevel);
  // The level both sides last agreed on, and a level being saved right now.
  const syncedRef = useRef(persisted);
  const pendingRef = useRef<number | null>(null);

  // Setting → zoom (startup load, Settings edit, another window's shortcut).
  useEffect(() => {
    // While a save is in flight, an older setting value is a stale echo.
    if (pendingRef.current !== null && persisted !== pendingRef.current) return;
    pendingRef.current = null;
    syncedRef.current = persisted;
    if (useAppStore.getState().zoomLevel !== persisted) {
      useAppStore.setState({ zoomLevel: persisted });
    }
  }, [persisted]);

  // Zoom → setting (the zoom shortcuts).
  useEffect(() => {
    const level = normalizeInterfaceZoom(zoomLevel);
    if (level === syncedRef.current) return;
    pendingRef.current = level;
    const timer = clock.setTimeout(() => {
      const current = currentSettingsView();
      // Before the settings document has loaded, saving would overwrite it.
      if (current === DEFAULT_SETTINGS_VIEW) {
        pendingRef.current = null;
        return;
      }
      void useAppStore
        .getState()
        .updateSettingsWith((s) => ({ ...s, interfaceZoom: zoomToSetting(level) }))
        .finally(() => {
          if (pendingRef.current === level) pendingRef.current = null;
        });
    }, ZOOM_PERSIST_DELAY_MS);
    return () => clock.clearTimeout(timer);
  }, [zoomLevel]);
}
