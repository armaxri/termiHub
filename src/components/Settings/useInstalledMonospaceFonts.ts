import { useEffect, useState } from "react";
import { createBrowserFontProbe } from "./fontCheck";
import { installedMonospaceFonts } from "./monospaceFonts";

/**
 * The installed monospace fonts the Font family picker offers (#6536), or
 * `null` where the webview cannot measure text (the unit-test DOM), in which
 * case the page shows only the free-text field. Measured once after mount, so
 * the probe never blocks the first paint of the page.
 */
export function useInstalledMonospaceFonts(): string[] | null {
  const [fonts, setFonts] = useState<string[] | null>(null);

  useEffect(() => {
    const probe = createBrowserFontProbe();
    if (probe) setFonts(installedMonospaceFonts(probe));
  }, []);

  return fonts;
}
