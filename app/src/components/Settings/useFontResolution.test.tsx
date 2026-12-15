import { describe, it, expect, vi, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { FontProbe, FontResolution } from "./fontCheck";

let probe: FontProbe | null = null;
vi.mock("./fontCheck", async (orig) => ({
  ...(await orig<typeof import("./fontCheck")>()),
  createBrowserFontProbe: () => probe,
}));

import { useFontResolution } from "./useFontResolution";

let seen: FontResolution | null | undefined;
function Probe({ setting }: { setting?: string }) {
  seen = useFontResolution(setting);
  return null;
}

function run(setting?: string) {
  const el = document.createElement("div");
  const root = createRoot(el);
  act(() => root.render(<Probe setting={setting} />));
  act(() => root.unmount());
}

describe("useFontResolution (#6525)", () => {
  afterEach(() => {
    probe = null;
    seen = undefined;
  });

  it("gives no resolution where text cannot be measured", () => {
    run("Menlo");
    expect(seen).toBeNull();
  });

  it("resolves the setting with the webview's probe", () => {
    probe = { isAvailable: (f) => f === "Menlo", isMonospace: () => true };
    run("Nope, Menlo");
    expect(seen).toEqual({
      requested: "Nope",
      effective: "Menlo",
      requestedMissing: true,
      monospace: true,
    });
  });
});
