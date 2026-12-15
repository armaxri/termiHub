import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { BreakableToken } from "./BreakableToken";

describe("BreakableToken (#6392)", () => {
  it("marks each joint with a <wbr> and keeps the text whole", () => {
    const html = renderToStaticMarkup(<BreakableToken text="/var/log/kube-exec" />);
    expect(html).toBe('<span class="ui-wrap-token">/var/<wbr/>log/<wbr/>kube-<wbr/>exec</span>');
  });

  it("leaves plain words without break marks", () => {
    const html = renderToStaticMarkup(<BreakableToken text="Could not connect" />);
    expect(html).toBe('<span class="ui-wrap-token">Could not connect</span>');
  });

  it("appends a class", () => {
    const html = renderToStaticMarkup(<BreakableToken text="a.b" className="x" />);
    expect(html).toContain('class="ui-wrap-token x"');
  });
});
