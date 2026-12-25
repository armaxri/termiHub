/**
 * #6439: names in dialogs, menus and file lists are cut in their middle — the
 * label keeps its box, `CutName` gives it a head and a tail.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { CutName } from "./TruncatedText";
import { UrlCut } from "./UrlCut";

function render(node: ReactNode): HTMLElement {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<span className="label">{node}</span>));
  return container.querySelector<HTMLElement>(".label")!;
}

/**
 * {@link render} in the document, then the labels' measure: one batch before
 * paint, of the labels that are in the document (#6584).
 */
async function renderMeasured(node: ReactNode): Promise<HTMLElement> {
  const label = render(node);
  document.body.appendChild(label.parentElement!);
  await act(async () => {});
  return label;
}

describe("CutName", () => {
  it("splits a long name into a head and a tail that keeps its end", () => {
    const label = render(<CutName text="quarterly-report-for-the-datacenter-final.pdf" />);
    const tail = label.querySelector(".ui-truncate__tail");
    expect(label.textContent).toBe("quarterly-report-for-the-datacenter-final.pdf");
    expect(label.querySelector(".ui-truncate--middle.ui-truncate--fill")).not.toBeNull();
    expect(tail?.textContent).toMatch(/\.pdf$/u);
  });

  it("keeps whole words in the tail of a name with spaces", () => {
    const label = render(
      <CutName text="Production database replica in the Frankfurt datacenter" />
    );
    expect(label.querySelector(".ui-truncate__tail")?.textContent).toBe("datacenter");
  });

  it("starts the tail where the caller measured it", () => {
    const label = render(<CutName text="the Frankfurt datacenter rack" tailStart={25} />);
    expect(label.querySelector(".ui-truncate__tail")?.textContent).toBe("rack");
  });

  it("renders a short name as plain text", () => {
    const label = render(<CutName text="notes.md" />);
    expect(label.innerHTML).toBe("notes.md");
  });

  it("marks a cut name for the shared tooltip only when asked (#6462)", () => {
    const name = "quarterly-report-for-the-datacenter-final.pdf";
    expect(render(<CutName text={name} />).querySelector("[data-full-text-tooltip]")).toBeNull();
    const label = render(<CutName text={name} tooltip />);
    expect(label.querySelector(".ui-truncate--middle[data-full-text-tooltip]")).not.toBeNull();
    expect(label.querySelector("[title]")).toBeNull();
  });

  it("names a short name with a tooltip in a plain title (#6462)", () => {
    const label = render(<CutName text="notes.md" tooltip="notes.md — symbolic link" />);
    expect(label.textContent).toBe("notes.md");
    expect(label.querySelector("[title]")?.getAttribute("title")).toBe("notes.md — symbolic link");
  });
});

describe("CutName among siblings in a narrow label (#6471)", () => {
  const PROD = "Kubernetes exec for the Frankfurt production cluster";
  const STAGING = "Kubernetes exec for the Frankfurt staging cluster";
  /** A monospace layout, 7px per code point, in a label `chars` wide; the head is cut. */
  function layout(chars: number) {
    const width = (el: Element) => Array.from(el.textContent ?? "").length * 7;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement
    ) {
      return { width: width(this), left: 0, right: width(this) } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (
      this: HTMLElement
    ) {
      return width(this);
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
      this: HTMLElement
    ) {
      if (this.classList.contains("ui-truncate--middle")) return chars * 7;
      return this.classList.contains("ui-truncate__head") ? 7 : width(this);
    });
  }

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("cuts the name alone when its sibling tail would leave the head `K` with no `…`", async () => {
    layout(19);
    const label = await renderMeasured(<CutName text={PROD} siblings={[PROD, STAGING]} />);
    const tail = label.querySelector<HTMLElement>(".ui-truncate__tail");
    expect(tail?.textContent).toBe("cluster");
    expect(label.textContent).toBe(PROD);
  });

  it("cuts the name alone when its sibling tail would leave the head a stub (#6861)", async () => {
    // Room for `Ku…production cluster`: two characters do not read as the name.
    layout(21);
    const label = await renderMeasured(<CutName text={PROD} siblings={[PROD, STAGING]} />);
    expect(label.querySelector(".ui-truncate__tail")?.textContent).toBe("cluster");
  });

  it("keeps the sibling tail while the head still has room for `Kube…`", async () => {
    layout(23);
    const label = await renderMeasured(<CutName text={PROD} siblings={[PROD, STAGING]} />);
    expect(label.querySelector(".ui-truncate__tail")?.textContent).toBe("production cluster");
  });

  it("keeps whole words of no more than its tail's length before the head is a stub (#6861)", async () => {
    const NIGHTLY = "Nightly backup of the Frankfurt database replica";
    // Room for `Nigh…database replica`, but the selected row gives it less.
    layout(20);
    const narrow = await renderMeasured(<CutName text={NIGHTLY} />);
    expect(narrow.querySelector(".ui-truncate__tail")?.textContent).toBe("replica");
    expect(narrow.textContent).toBe(NIGHTLY);
    layout(21);
    const wider = await renderMeasured(<CutName text={NIGHTLY} />);
    expect(wider.querySelector(".ui-truncate__tail")?.textContent).toBe("database replica");
  });

  it("gives up a caller-measured file name wider than its label (#8309)", async () => {
    const PATH =
      "/home/visual/Minutes of the review meeting in Frankfurt and Amsterdam 2026-12-08.md";
    const at = PATH.lastIndexOf("/");
    // Room for `/home/v…/Minutes of …`? No: the file name alone is wider.
    layout(30);
    const narrow = await renderMeasured(<CutName text={PATH} tailStart={at} />);
    const tail = narrow.querySelector(".ui-truncate__tail")?.textContent ?? "";
    expect(tail.length).toBeLessThan(PATH.length - at);
    expect(tail).toMatch(/2026-12-08\.md$/u);
    expect(narrow.textContent).toBe(PATH);
  });

  it("keeps a caller-measured file name while it fits (#8309)", async () => {
    const PATH = "/etc/nginx/sites-available/app.conf";
    layout(20);
    const label = await renderMeasured(<CutName text={PATH} tailStart={PATH.lastIndexOf("/")} />);
    expect(label.querySelector(".ui-truncate__tail")?.textContent).toBe("/app.conf");
  });

  it("keeps the sibling tail where nothing can be measured", async () => {
    const label = await renderMeasured(<CutName text={PROD} siblings={[PROD, STAGING]} />);
    expect(label.querySelector(".ui-truncate__tail")?.textContent).toBe("production cluster");
  });
});

describe("UrlCut", () => {
  it("keeps the domain and the last segment as pieces, the URL as its text", () => {
    const url = "api.staging.example.com/v2/health/readiness";
    const label = render(<UrlCut text={url} />);
    expect(label.textContent).toBe(url);
    expect(label.querySelector(".url-cut__domain")?.textContent).toBe("example.com/");
    expect(label.querySelector(".url-cut__last")?.textContent).toBe("/readiness");
    expect(label.querySelector("[data-drop=host]")?.textContent).toBe(".staging.");
    expect(label.querySelector("[data-drop=path]")?.textContent).toBe("v2/health");
  });

  it("cuts what is not a URL like any name", () => {
    const label = render(<UrlCut text="Production database replica in the Frankfurt datacenter" />);
    expect(label.querySelector(".url-cut")).toBeNull();
    expect(label.querySelector(".ui-truncate__tail")).not.toBeNull();
  });
});

describe("CutName among siblings (#6452)", () => {
  const PROD = "Kubernetes exec for the Frankfurt production cluster";
  const STAGING = "Kubernetes exec for the Frankfurt staging cluster";

  it("keeps the word a name parts from its siblings by in the tail", () => {
    const label = render(<CutName text={PROD} siblings={[PROD, STAGING]} />);
    expect(label.querySelector(".ui-truncate__tail")?.textContent).toBe("production cluster");
    expect(label.textContent).toBe(PROD);
  });

  it("cuts alone without siblings", () => {
    const label = render(<CutName text={PROD} />);
    expect(label.querySelector(".ui-truncate__tail")?.textContent).toBe("cluster");
  });
});

describe("CutName highlight (#8603)", () => {
  const highlights = new Map<string, { ranges: Range[] }>();

  function painted(): string[] {
    return (highlights.get("tree-filter-match")?.ranges ?? []).map((r) => r.toString());
  }

  afterEach(() => {
    highlights.clear();
    vi.unstubAllGlobals();
  });

  it("marks a search's match in a short name with the shared MatchText", () => {
    const label = render(<CutName text="notes.md" highlight={{ start: 0, end: 5 }} />);
    expect(label.querySelector("mark.search-match")?.textContent).toBe("notes");
    expect(label.textContent).toBe("notes.md");
  });

  it("paints a search's match across a cut name's head and tail, keeping the cut", async () => {
    vi.stubGlobal(
      "Highlight",
      class {
        ranges: Range[];
        constructor(...ranges: Range[]) {
          this.ranges = ranges;
        }
      }
    );
    vi.stubGlobal("CSS", { highlights });
    const name = "quarterly-report-for-the-datacenter-final.pdf";
    const at = name.indexOf("report");
    const label = await renderMeasured(
      <CutName text={name} highlight={{ start: at, end: at + "report".length }} />
    );
    expect(label.querySelector(".ui-truncate__head")).not.toBeNull();
    expect(label.querySelector("mark")).toBeNull();
    expect(painted()).toEqual(["report"]);
  });
});
