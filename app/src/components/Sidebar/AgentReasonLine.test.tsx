import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { AgentReasonLine } from "./AgentReasonLine";

const STEPS = [{ id: "details" as const, label: "Show error" }];

describe("AgentReasonLine (#6392)", () => {
  it("keeps a named host whole in one ellipsizing span", () => {
    const html = renderToStaticMarkup(
      <AgentReasonLine
        agentId="a"
        reason={{
          text: "Could not reach agent-down.example.com.",
          host: "agent-down.example.com",
          steps: STEPS,
          tone: "error",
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
        reason={{ text: "Read /etc/ssh/config failed", steps: STEPS, tone: "error" }}
        onStep={vi.fn()}
      />
    );
    expect(html).toContain(
      '<span class="ui-wrap-token">Read /etc/<wbr/>ssh/<wbr/>config failed</span>'
    );
  });
});

describe("AgentReasonLine next steps (#6526)", () => {
  const REASON = {
    text: "Could not reach agent-down.example.com.",
    host: "agent-down.example.com",
    steps: [
      { id: "edit" as const, label: "Edit remote agent" },
      { id: "details" as const, label: "Show error" },
    ],
    tone: "error" as const,
  };

  function render(onStep = vi.fn()) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => root.render(<AgentReasonLine agentId="a" reason={REASON} onStep={onStep} />));
    return { container, unmount: () => act(() => root.unmount()) };
  }

  it("puts the steps on their own line, apart from the sentence", () => {
    const { container, unmount } = render();
    const steps = container.querySelector('[data-testid="agent-reason-steps-a"]');
    expect(steps?.className).toBe("agent-node__steps");
    // The sentence is not inside the steps' line.
    expect(steps?.textContent).not.toContain("Could not reach");
    expect(steps?.querySelectorAll("button")).toHaveLength(2);
    unmount();
  });

  it("separates two steps with a visible · that a screen reader skips", () => {
    const { container, unmount } = render();
    const steps = container.querySelector('[data-testid="agent-reason-steps-a"]')!;
    const seps = steps.querySelectorAll(".agent-node__step-sep");
    expect(seps).toHaveLength(1);
    expect(seps[0].getAttribute("aria-hidden")).toBe("true");
    expect(seps[0].textContent).toBe(" · ");
    // The separator sits between the two buttons, not inside either.
    const [edit, details] = steps.querySelectorAll("button");
    expect(edit.textContent).toBe("Edit remote agent");
    expect(details.textContent).toBe("Show error");
    expect(edit.compareDocumentPosition(seps[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      seps[0].compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    unmount();
  });

  it("names Details by what it opens", () => {
    const { container, unmount } = render();
    const details = container.querySelector('[data-testid="agent-reason-step-details-a"]');
    expect(details?.textContent).toBe("Show error");
    unmount();
  });

  it("takes each step on its own button", () => {
    const onStep = vi.fn();
    const { container, unmount } = render(onStep);
    act(() =>
      (
        container.querySelector('[data-testid="agent-reason-step-edit-a"]') as HTMLButtonElement
      ).click()
    );
    act(() =>
      (
        container.querySelector('[data-testid="agent-reason-step-details-a"]') as HTMLButtonElement
      ).click()
    );
    expect(onStep.mock.calls).toEqual([["edit"], ["details"]]);
    unmount();
  });

  it("shows no steps line when there is no step", () => {
    const html = renderToStaticMarkup(
      <AgentReasonLine
        agentId="a"
        reason={{ text: "x", steps: [], tone: "error" }}
        onStep={vi.fn()}
      />
    );
    expect(html).not.toContain("agent-node__steps");
  });
});

describe("AgentReasonLine tone (#6692)", () => {
  it("shows a failure as an error and a missing agent as a neutral next step", () => {
    const failed = renderToStaticMarkup(
      <AgentReasonLine
        agentId="a"
        reason={{ text: "x", steps: [], tone: "error" }}
        onStep={vi.fn()}
      />
    );
    expect(failed).toContain('data-state="error"');
    const missing = renderToStaticMarkup(
      <AgentReasonLine
        agentId="a"
        reason={{
          text: "The termiHub agent is not installed on box.",
          steps: [{ id: "setup", label: "Set up agent" }],
          tone: "info",
        }}
        onStep={vi.fn()}
      />
    );
    expect(missing).toContain('data-state="info"');
    expect(missing).not.toContain('data-state="error"');
    expect(missing).not.toContain("Show error");
  });
});
