import { useEffect, useMemo, useState } from "react";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { DEFAULT_TERMINAL_FACE } from "@/components/Terminal/terminalDefaults";
import {
  createBrowserFontProbe,
  cssFamily,
  parseFontFamilyList,
  resolveFontSetting,
  type FontResolution,
} from "./fontCheck";

/**
 * What the terminal renders with for a font family setting (#6525), or `null`
 * where the webview cannot measure text. Loads the requested and the bundled
 * default face first and resolves again once they are in, so a bundled face
 * that had not been fetched yet is measured as itself.
 */
export function useFontResolution(setting: string | undefined): FontResolution | null {
  const [probe] = useState(createBrowserFontProbe);
  /** The measurement taken after the faces loaded, tagged with its setting. */
  const [loaded, setLoaded] = useState<{
    setting: string | undefined;
    resolution: FontResolution;
  } | null>(null);

  useEffect(() => {
    if (!probe || typeof document === "undefined" || !document.fonts) return;
    let live = true;
    const families = [parseFontFamilyList(setting)[0], DEFAULT_TERMINAL_FACE].filter(
      (f): f is string => Boolean(f)
    );
    void Promise.all(
      families.map((f) =>
        withLoggedFallback(
          document.fonts.load(`16px ${cssFamily(f)}`),
          [],
          "font_preview",
          `could not load font ${f}`,
          "debug"
        )
      )
    ).then(() => {
      if (live) setLoaded({ setting, resolution: resolveFontSetting(setting, probe) });
    });
    return () => {
      live = false;
    };
  }, [probe, setting]);

  // Measure right away; once the faces have loaded, the effect measures again.
  const immediate = useMemo(
    () => (probe ? resolveFontSetting(setting, probe) : null),
    [probe, setting]
  );
  return loaded && loaded.setting === setting ? loaded.resolution : immediate;
}
