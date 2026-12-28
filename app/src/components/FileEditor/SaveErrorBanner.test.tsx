import { vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SaveErrorBanner } from "./SaveErrorBanner";
import { MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { tooltipOf, withTooltip } from "@/test/tooltip";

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

/** The declarations of the first rule whose selector list names `selector`. */
function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|[},\\s])${escaped}\\s*\\{([^}]*)\\}`, "m").exec(css);
  return match?.[1] ?? "";
}

describe("SaveErrorBanner tone (#8238)", () => {
  it("draws the failure octagon red while the banner text keeps --text-primary", () => {
    act(() => {
      root.render(
        withTooltip(
          <SaveErrorBanner
            failure={{
              verb: "save",
              title: "Couldn't save notes.txt",
              reason: "Permission denied",
              permission: true,
              connectionLost: false,
              hint: null,
            }}
            onDismiss={() => {}}
          />
        )
      );
    });
    const banner = container.querySelector('[data-testid="file-editor-save-error"]')!;
    const glyph = banner.querySelector('[data-icon="failure"]');
    expect(glyph).not.toBeNull();
    expect(glyph!.classList.contains(MEANING_TONE_CLASS.failure)).toBe(true);

    const uiCss = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "ui", "ui.css"),
      "utf8"
    );
    expect(ruleBody(uiCss, `svg.${MEANING_TONE_CLASS.failure}`)).toMatch(
      /color:\s*var\(--color-error\)/
    );
    expect(ruleBody(uiCss, `svg.${MEANING_TONE_CLASS.warning}`)).toMatch(
      /color:\s*var\(--color-warning\)/
    );
    // The shared pane notice (#8665) keeps the text --text-primary on its error tint.
    const noticeCss = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "ui", "PaneNotice.css"),
      "utf8"
    );
    expect(ruleBody(noticeCss, ".ui-pane-notice--error")).toMatch(/color:\s*var\(--text-primary\)/);
  });
});

describe("SaveErrorBanner reconnect (#8391)", () => {
  const lost = {
    verb: "save",
    title: "Couldn't save notes.txt",
    reason: "The connection to the server was lost.",
    permission: false,
    connectionLost: true,
    hint: null,
  };

  it("offers Reconnect and retry in place of Retry for a lost connection", () => {
    const onReconnect = vi.fn();
    const onRetry = vi.fn();
    act(() => {
      root.render(
        withTooltip(
          <SaveErrorBanner
            failure={lost}
            onRetry={onRetry}
            onReconnect={onReconnect}
            onDismiss={() => {}}
          />
        )
      );
    });
    expect(container.querySelector('[data-testid="file-editor-save-error-retry"]')).toBeNull();
    const btn = container.querySelector<HTMLButtonElement>(
      '[data-testid="file-editor-save-error-reconnect"]'
    )!;
    expect(btn.textContent).toBe("Reconnect and retry");
    act(() => btn.click());
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("falls back to Retry when the session cannot be reconnected", () => {
    act(() => {
      root.render(
        withTooltip(<SaveErrorBanner failure={lost} onRetry={() => {}} onDismiss={() => {}} />)
      );
    });
    expect(container.querySelector('[data-testid="file-editor-save-error-reconnect"]')).toBeNull();
    expect(container.querySelector('[data-testid="file-editor-save-error-retry"]')).not.toBeNull();
  });

  // #8664: the hint and the button never disagree.
  it("hides Retry and shows the won't-help hint for a cause that is not the link", () => {
    act(() => {
      root.render(
        withTooltip(
          <SaveErrorBanner
            failure={{
              ...lost,
              reason: "Permission denied: you don't have write access to this file.",
              permission: true,
              connectionLost: false,
              hint: "Retry won't help until the permissions allow it.",
            }}
            onRetry={() => {}}
            onReconnect={() => {}}
            onSaveLocalCopy={() => {}}
            onDismiss={() => {}}
          />
        )
      );
    });
    expect(container.querySelector('[data-testid="file-editor-save-error-reconnect"]')).toBeNull();
    expect(container.querySelector('[data-testid="file-editor-save-error-retry"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="file-editor-save-error-hint"]')?.textContent
    ).toBe("Retry won't help until the permissions allow it.");
    // The ways that can still help stay.
    expect(
      container.querySelector('[data-testid="file-editor-save-error-save-local"]')
    ).not.toBeNull();
  });
});

describe("SaveErrorBanner for a failed reload (#8663)", () => {
  it("names the reload in Retry's tooltip, not the save", () => {
    const onRetry = vi.fn();
    act(() => {
      root.render(
        withTooltip(
          <SaveErrorBanner
            failure={{
              verb: "reload",
              title: "Couldn't reload notes.txt",
              reason: "Permission denied: you don't have read access to this file.",
              permission: true,
              connectionLost: false,
              hint: null,
            }}
            onRetry={onRetry}
            onDismiss={() => {}}
          />
        )
      );
    });
    const retry = container.querySelector(
      '[data-testid="file-editor-save-error-retry"]'
    ) as HTMLButtonElement;
    expect(retry.hasAttribute("title")).toBe(false);
    expect(tooltipOf(retry)).toBe("Try the reload again");
    act(() => retry.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
