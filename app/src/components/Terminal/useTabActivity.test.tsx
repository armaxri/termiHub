/**
 * The marks the strip, the tab list and the palette draw obey Settings ▸
 * Terminal ▸ "Mark background tabs with new output" (#8360): output only while
 * it is on (the default), a bell always.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AppSettings } from "@/types/connection";

const settings: { current: Partial<AppSettings> } = { current: {} };

vi.mock("@/services/workspaceSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workspaceSettings")>()),
  useEffectiveSettings: () => settings.current,
}));

import { reportTabActivity, resetTabActivityForTest } from "./tabActivity";
import { useTabActivityOf } from "./useTabActivity";

let root: Root | null = null;

/** Render the hook and return the function it gave. */
function activityOf(): (tabId: string) => string | undefined {
  let got: ((tabId: string) => string | undefined) | null = null;
  function Probe() {
    got = useTabActivityOf();
    return null;
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<Probe />));
  return got!;
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

beforeEach(() => {
  resetTabActivityForTest();
  reportTabActivity("out", "output", { onScreen: false });
  reportTabActivity("ring", "bell", { onScreen: false });
});

describe("useTabActivityOf (#8360)", () => {
  it("shows the output mark by default", () => {
    settings.current = {};
    const of = activityOf();
    expect(of("out")).toBe("output");
    expect(of("ring")).toBe("bell");
    expect(of("quiet")).toBeUndefined();
  });

  it("hides the output mark when switched off, never the bell", () => {
    settings.current = { backgroundTabOutputMark: false };
    const of = activityOf();
    expect(of("out")).toBeUndefined();
    expect(of("ring")).toBe("bell");
  });
});
