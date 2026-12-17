/**
 * #6439: a name on two lines keeps whole words on its first line and is cut
 * only on its second. Text is measured at 10px per character.
 */
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

vi.mock("@/utils/textMeasure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/textMeasure")>()),
  textMeasurer: () => (text: string) => text.length * 10,
}));

import {
  lineStarts,
  oneLineTail,
  secondLineStart,
  secondLineTail,
  TwoLineName,
} from "./TwoLineName";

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

describe("oneLineTail (#7884)", () => {
  const AGENT = "Raspberry Pi in the lab behind the office firewall";

  it("leaves a name whose usual tail leaves its head a readable start to the shared cut", () => {
    // "Rasp…" (50) and "firewall" (80) fit in 200.
    expect(oneLineTail(el, AGENT, 200)).toBeUndefined();
  });

  it("leaves a name that fits alone", () => {
    expect(oneLineTail(el, "Pi", 100)).toBeUndefined();
  });

  it("shortens the tail so the head keeps a readable start and its ellipsis", () => {
    // 90px: "Rasp…" takes 50, so the tail may take 40: "wall", never "Rfirewall".
    expect(AGENT.slice(oneLineTail(el, AGENT, 90) ?? 0)).toBe("wall");
  });

  it("cuts the name at its end when no readable tail is left", () => {
    // 70px: "Rasp…" takes 50, the 20 left hold no tail of three characters.
    expect(oneLineTail(el, AGENT, 70)).toBe(AGENT.length);
  });

  it("never starts a tail in the middle of a surrogate pair", () => {
    const name = "Raspberry Pi \u{1F525}\u{1F525}\u{1F525}";
    const start = oneLineTail(el, name, 90);
    expect(start).toBeDefined();
    const code = name.charCodeAt(start!);
    expect(code >= 0xdc00 && code <= 0xdfff).toBe(false);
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

  describe("in a label too narrow for the first word (#7884)", () => {
    const AGENT = "Raspberry Pi in the lab behind the office firewall";

    function renderAt(width: number): { label: HTMLElement; unmount: () => void } {
      const spy = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);
      act(() => root.render(<TwoLineName text={AGENT} data-testid="name" />));
      const label = container.querySelector<HTMLElement>('[data-testid="name"]')!;
      return {
        label,
        unmount: () => {
          act(() => root.unmount());
          container.remove();
          spy.mockRestore();
        },
      };
    }

    it("keeps a head, a cut and a shortened tail on one line", () => {
      // 80px: "Raspberry" (90) does not fit; "Rasp…" (50) leaves 30 for "all".
      const { label, unmount } = renderAt(80);
      const lines = label.querySelectorAll(".ui-two-lines__line");
      expect(lines).toHaveLength(1);
      expect(label.querySelector(".ui-truncate__tail")?.textContent).toBe("all");
      expect(label.querySelector(".ui-truncate__head")?.textContent).toBe(AGENT.slice(0, -3));
      expect(label.textContent).toBe(AGENT);
      unmount();
    });

    it("cuts the name at its end, with a drawn ellipsis, when no tail fits", () => {
      const { label, unmount } = renderAt(70);
      const line = label.querySelector<HTMLElement>(".ui-two-lines__line")!;
      expect(line.classList.contains("ui-two-lines__line--end-cut")).toBe(true);
      expect(label.querySelector(".ui-truncate__tail")).toBeNull();
      expect(label.textContent).toBe(AGENT);
      unmount();
    });
  });
});
