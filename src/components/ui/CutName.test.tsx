/**
 * #6439: names in dialogs, menus and file lists are cut in their middle — the
 * label keeps its box, `CutName` gives it a head and a tail.
 */
import { describe, expect, it } from "vitest";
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
