/**
 * #9020: the shared details list of the placeholder tabs and the
 * changed-connection prompt (#8466).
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
});
