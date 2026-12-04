import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { AgentReasonLine } from "./AgentReasonLine";

const STEPS = [{ id: "details" as const, label: "Details" }];

describe("AgentReasonLine (#6392)", () => {
  it("keeps a named host whole in one ellipsizing span", () => {
    const html = renderToStaticMarkup(
      <AgentReasonLine
        agentId="a"
        reason={{
          text: "Could not reach agent-down.example.com.",
          host: "agent-down.example.com",
          steps: STEPS,
        }}
        onStep={vi.fn()}
      />
    );
    expect(html).toMatch(
      /Could not reach <span class="ui-truncate ui-token-host"[^>]*>agent-down\.example\.com<\/span>\./
    );
    expect(html).not.toContain("<wbr/>");
  });

  it("wraps a raw error only at the joints of its tokens", () => {
    const html = renderToStaticMarkup(
      <AgentReasonLine
        agentId="a"
        reason={{ text: "Read /etc/ssh/config failed", steps: STEPS }}
        onStep={vi.fn()}
      />
    );
    expect(html).toContain(
      '<span class="ui-wrap-token">Read /etc/<wbr/>ssh/<wbr/>config failed</span>'
    );
  });
});
