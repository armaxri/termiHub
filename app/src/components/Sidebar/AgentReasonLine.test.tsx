import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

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
      /Could not reach <span class="row-reason__host-run"><span class="ui-truncate ui-token-host"[^>]*>agent-down\.example\.com<\/span>\.<\/span>/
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
    // No spaces around it: a space would start a wrapped line one space in.
    expect(seps[0].textContent).toBe("·");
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

describe("RowReasonLine wrapping (#9019)", () => {
  function renderReason(text: string, host?: string) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        <AgentReasonLine
          agentId="w"
          reason={{
            text,
            host,
            steps: [
              { id: "edit" as const, label: "Edit remote agent" },
              { id: "ping" as const, label: "Ping host" },
              { id: "details" as const, label: "Show error" },
            ],
            tone: "error",
          }}
          onStep={vi.fn()}
        />
      )
    );
    return { container, unmount: () => act(() => root.unmount()) };
  }

  it("glues the closing period to the host in one no-wrap run", () => {
    const { container, unmount } = renderReason(
      "Host unreachable: agent-down.example.com.",
      "agent-down.example.com"
    );
    const run = container.querySelector(".row-reason__host-run")!;
    expect(run).not.toBeNull();
    expect(run.textContent).toBe("agent-down.example.com.");
    expect(run.querySelector(".ui-token-host")?.textContent).toBe("agent-down.example.com");
    // Nothing after the run is left to wrap alone.
    expect((run.nextElementSibling as HTMLElement).className).toBe("agent-node__steps");
    const between = run.nextSibling === run.nextElementSibling ? "" : run.nextSibling?.textContent;
    expect(between ?? "").toBe("");
    unmount();
  });

  it("glues only up to the next space, the rest of the sentence still wraps", () => {
    const { container, unmount } = renderReason(
      "Could not reach edge.example: it refused the key.",
      "edge.example"
    );
    const run = container.querySelector(".row-reason__host-run")!;
    expect(run.textContent).toBe("edge.example:");
    expect(run.nextSibling?.textContent).toBe(" it refused the key.");
    unmount();
  });

  it("puts each separator inside the step it leads, never at a line's end", () => {
    const { container, unmount } = renderReason("Host unreachable.");
    const stepSpans = container.querySelectorAll(".agent-node__steps > .service-row__step");
    expect(stepSpans).toHaveLength(3);
    expect(stepSpans[0].querySelector(".agent-node__step-sep")).toBeNull();
    for (const step of Array.from(stepSpans).slice(1)) {
      const [sep, button] = Array.from(step.children);
      expect(sep.className).toBe("agent-node__step-sep");
      expect(sep.textContent).toBe("·");
      expect(button.tagName).toBe("BUTTON");
    }
    unmount();
  });

  it("styles a step as one no-wrap item in a wrapping row", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "ConnectionList.css"),
      "utf8"
    );
    const rule = (selector: string) => {
      const at = css.indexOf(`${selector} {`);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      return css.slice(at, css.indexOf("}", at));
    };
    expect(rule(".agent-node__steps")).toMatch(/flex-wrap:\s*wrap/);
    expect(rule(".agent-node__steps .service-row__step")).toMatch(/white-space:\s*nowrap/);
    // Each line's leading "·" hangs left of the indent and is cut off; the
    // first step holds an empty box of its width in its place (#9167).
    expect(rule(".agent-node__steps")).toMatch(/margin-left:\s*calc\(-1/);
    expect(rule(".agent-node__steps")).toMatch(/clip-path:\s*inset\(/);
    expect(rule(".agent-node__step-sep")).toMatch(/width:\s*var\(--row-step-sep-width\)/);
    expect(rule(".agent-node__steps .service-row__step:first-child::before")).toMatch(
      /width:\s*var\(--row-step-sep-width\)/
    );
    expect(rule(".row-reason__host-run")).toMatch(/white-space:\s*nowrap/);
  });
});
