/**
 * #9020, #9678: the one label / value fact list of the app (placeholder tabs,
 * confirmations, run details, build info, the status bar's SSH details).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DetailsList, DetailsRow } from "./DetailsList";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("DetailsList (#9020)", () => {
  it("renders a description list of label / value rows", () => {
    act(() =>
      root.render(
        <DetailsList id="d1" className="extra">
          <DetailsRow label="Connection">Prod</DetailsRow>
          <DetailsRow label="Reason" tone="error" data-testid="reason" valueClassName="mine">
            Gone
          </DetailsRow>
        </DetailsList>
      )
    );
    const dl = container.querySelector("dl")!;
    expect(dl.id).toBe("d1");
    expect(dl.className).toBe("ui-details extra");
    expect([...dl.querySelectorAll(".ui-details__row dt")].map((e) => e.textContent)).toEqual([
      "Connection",
      "Reason",
    ]);
    const [plain, reason] = [...dl.querySelectorAll("dd")];
    expect(plain.getAttribute("class")).toBeNull();
    expect(reason.className).toBe("ui-details__value--error mine");
    expect(reason.dataset.testid).toBe("reason");
  });

  it("is left-aligned body text that wraps only between words", () => {
    const css = readFileSync(join(__dirname, "DetailsList.css"), "utf8");
    expect(css).toMatch(/font-family:\s*var\(--font-family\)/);
    expect(css).toMatch(/overflow-wrap:\s*break-word/);
    expect(css).not.toMatch(/break-all/);
    expect(css).not.toMatch(/text-align:\s*right/);
  });

  it("sets an identifier in monospace and a compact list in small text (#9678)", () => {
    act(() =>
      root.render(
        <DetailsList density="compact" data-testid="list">
          <DetailsRow
            label="File"
            mono
            valueTitle="tip"
            data-testid="file"
            rowClassName="mine"
            rowProps={{ "data-param": "path" }}
          >
            /etc/hosts
          </DetailsRow>
        </DetailsList>
      )
    );
    const dl = container.querySelector("dl")!;
    expect(dl.className).toBe("ui-details ui-details--compact");
    const row = dl.querySelector(".ui-details__row") as HTMLElement;
    expect(row.className).toBe("ui-details__row mine");
    expect(row.dataset.param).toBe("path");
    const dd = container.querySelector("[data-testid='file']")!;
    expect(dd.className).toBe("ui-details__value--mono");
    expect(dd.getAttribute("title")).toBe("tip");
    const css = readFileSync(join(__dirname, "DetailsList.css"), "utf8");
    expect(css).toMatch(/\.ui-details__value--mono\s*\{[^}]*font-family:\s*var\(--font-mono\)/);
    expect(css).toMatch(/\.ui-details--compact\s*\{[^}]*font-size:\s*var\(--font-size-sm\)/);
  });

  it("lets the caller wrap the value cell, e.g. in a tooltip trigger (#9678)", () => {
    act(() =>
      root.render(
        <DetailsList>
          <DetailsRow
            label="Auth"
            data-testid="auth"
            wrapValue={(value) => <section data-testid="wrap">{value}</section>}
          >
            key
          </DetailsRow>
        </DetailsList>
      )
    );
    const wrap = container.querySelector("[data-testid='wrap']")!;
    expect(wrap.parentElement?.className).toBe("ui-details__row");
    expect(wrap.firstElementChild?.tagName).toBe("DD");
  });

  it("never cuts a value (#9678)", () => {
    const css = readFileSync(join(__dirname, "DetailsList.css"), "utf8");
    expect(css).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(css).not.toMatch(/overflow:\s*hidden/);
  });
});
