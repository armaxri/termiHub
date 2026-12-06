/**
 * #6439: a name on two lines keeps whole words on its first line and is cut
 * only on its second. Text is measured at 10px per character.
 */
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

vi.mock("@/utils/ellipsisGap", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/ellipsisGap")>()),
  textWidthIn: (_el: HTMLElement, text: string) => text.length * 10,
}));

import { lineStarts, secondLineStart, secondLineTail, TwoLineName } from "./TwoLineName";

const el = document.createElement("span");
const NAME = "Edge gateway in the Frankfurt datacenter rack";

describe("secondLineStart", () => {
  it("keeps a name that fits on one line", () => {
    expect(secondLineStart(el, NAME, 1000)).toBe(-1);
  });

  it("puts the words that fit on the first line", () => {
    // 200px hold "Edge gateway in the" (19 characters).
    expect(NAME.slice(0, secondLineStart(el, NAME, 200))).toBe("Edge gateway in the ");
  });

  it("cuts on one line when not even the first word fits", () => {
    expect(secondLineStart(el, NAME, 30)).toBe(-1);
  });
});

describe("secondLineTail", () => {
  it("leaves a second line that fits alone", () => {
    expect(secondLineTail(el, "datacenter rack", 200)).toBeUndefined();
  });

  it("keeps the most whole words at the end that leave room for the first word", () => {
    const line = "the Frankfurt datacenter rack";
    // 110px: "the…" takes 40, so the tail may take 70: "rack", not "datacenter rack".
    expect(line.slice(secondLineTail(el, line, 110) ?? 0)).toBe("rack");
  });
});

describe("joints (#6469)", () => {
  const SERVICE = "grafana-prod-eu-central-metrics_exporter.internal/v2";

  it("starts a line after a word, and with joints after - _ . / too", () => {
    expect(lineStarts("db replica")).toEqual([3]);
    expect(lineStarts("grafana-prod")).toEqual([]);
    expect(lineStarts("grafana-prod a_b.c/d", true)).toEqual([8, 13, 15, 17, 19]);
  });

  it("breaks an id-like name at its last joint that fits", () => {
    // 200px hold 20 characters: "grafana-prod-eu-" is the most whole segments.
    expect(SERVICE.slice(0, secondLineStart(el, SERVICE, 200, true))).toBe("grafana-prod-eu-");
  });

  it("without joints cuts an id-like name on one line", () => {
    expect(secondLineStart(el, SERVICE, 200)).toBe(-1);
  });

  it("keeps whole segments at the end of a second line that does not fit", () => {
    const line = "central-metrics_exporter.internal/v2";
    // 200px: "central-…" takes 90, so the tail may take 110: "internal/v2".
    expect(line.slice(secondLineTail(el, line, 200, true) ?? 0)).toBe("internal/v2");
  });

  it("leaves one unbreakable run on the second line to the shared middle cut", () => {
    expect(secondLineTail(el, "supercalifragilisticexpialidocious", 100, true)).toBeUndefined();
  });
});

describe("TwoLineName", () => {
  it("renders the whole name as its text, with its full text for the sizer", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => root.render(<TwoLineName text={NAME} data-testid="name" />));
    const label = container.querySelector<HTMLElement>('[data-testid="name"]')!;
    expect(label.textContent).toBe(NAME);
    expect(label.dataset.full).toBe(NAME);
    expect(label.classList.contains("ui-two-lines")).toBe(true);
    act(() => root.unmount());
  });
});
