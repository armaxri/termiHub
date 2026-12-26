/**
 * TruncatedText (#4709): an ellipsized label explains itself with the full text
 * in a tooltip — but only when it is actually clipped.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { MiddleCutText, TruncatedText } from "./TruncatedText";
import { withTooltip } from "@/test/tooltip";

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

function renderText(): HTMLSpanElement {
  act(() =>
    root.render(
      withTooltip(<TruncatedText data-testid="txt">a-very-long-workspace-name</TruncatedText>)
    )
  );
  return container.querySelector('[data-testid="txt"]') as HTMLSpanElement;
}

/** Give the span a fake layout: `scroll` px of content in a `client` px box. */
function setLayout(el: HTMLElement, scroll: number, client: number) {
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: scroll });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: client });
}

function hover(el: HTMLElement) {
  act(() => {
    // React derives onPointerEnter from a bubbling pointerover.
    el.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
  });
  act(() => {
    el.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
  });
}

function tooltipText(): string | null {
  return document.querySelector('[role="tooltip"]')?.textContent ?? null;
}

describe("TruncatedText", () => {
  it("renders the full text in the DOM with the truncation class", () => {
    const el = renderText();
    expect(el.textContent).toBe("a-very-long-workspace-name");
    expect(el.classList.contains("ui-truncate")).toBe(true);
  });

  it("shows no tooltip when the text fits", () => {
    const el = renderText();
    setLayout(el, 100, 100);
    hover(el);
    expect(tooltipText()).toBeNull();
  });

  it("shows the full text in a tooltip when the text is clipped", () => {
    let el = renderText();
    setLayout(el, 300, 80);
    hover(el);
    // The tooltip root mounts on the first clipped hover; re-query the span.
    el = container.querySelector('[data-testid="txt"]') as HTMLSpanElement;
    setLayout(el, 300, 80);
    act(() => {
      el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(tooltipText()).toContain("a-very-long-workspace-name");
  });

  describe("tailStart: a caller-placed cut (#6516)", () => {
    it("starts the tail where the caller says, e.g. at a path's file name", () => {
      act(() =>
        root.render(
          withTooltip(
            <TruncatedText data-testid="txt" tailStart={12}>
              /home/u/.ssh/id_ed25519
            </TruncatedText>
          )
        )
      );
      const el = container.querySelector('[data-testid="txt"]') as HTMLSpanElement;
      expect(el.classList.contains("ui-truncate--middle")).toBe(true);
      expect(el.querySelector(".ui-truncate__head")!.textContent).toBe("/home/u/.ssh");
      expect(el.querySelector(".ui-truncate__tail")!.textContent).toBe("/id_ed25519");
    });

    it("leaves the label uncut when the tail would be all or nothing", () => {
      act(() =>
        root.render(
          withTooltip(
            <TruncatedText data-testid="txt" tailStart={0}>
              id_ed25519
            </TruncatedText>
          )
        )
      );
      const el = container.querySelector('[data-testid="txt"]') as HTMLSpanElement;
      expect(el.classList.contains("ui-truncate--middle")).toBe(false);
      expect(el.textContent).toBe("id_ed25519");
    });
  });

  describe("keepEnd: middle truncation (#6214)", () => {
    function renderMiddle(text: string): HTMLSpanElement {
      act(() =>
        root.render(
          withTooltip(
            <TruncatedText data-testid="txt" keepEnd={8}>
              {text}
            </TruncatedText>
          )
        )
      );
      return container.querySelector('[data-testid="txt"]') as HTMLSpanElement;
    }

    it("keeps the end whole and lets only the head ellipsize", () => {
      const el = renderMiddle("History macro be18cb12");
      expect(el.textContent).toBe("History macro be18cb12");
      expect(el.classList.contains("ui-truncate--middle")).toBe(true);
      expect(el.querySelector(".ui-truncate__head")!.textContent).toBe("History macro ");
      expect(el.querySelector(".ui-truncate__tail")!.textContent).toBe("be18cb12");
    });

    it("leaves a short label whole", () => {
      const el = renderMiddle("Deploy");
      expect(el.textContent).toBe("Deploy");
      expect(el.classList.contains("ui-truncate--middle")).toBe(false);
      expect(el.querySelector(".ui-truncate__tail")).toBeNull();
    });

    it("shows the full text in a tooltip when the head is clipped", () => {
      const head = () => {
        const h = container.querySelector(".ui-truncate__head") as HTMLElement;
        setLayout(h, 300, 40);
        return h;
      };
      renderMiddle("History macro be18cb12");
      hover(head());
      act(() => {
        head().dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      });
      expect(tooltipText()).toContain("History macro be18cb12");
    });

    it("shows no tooltip when the head fits", () => {
      renderMiddle("History macro be18cb12");
      const h = container.querySelector(".ui-truncate__head") as HTMLElement;
      setLayout(h, 100, 100);
      hover(h);
      expect(tooltipText()).toBeNull();
    });
  });
});

describe("TruncatedText noTooltip (#6413)", () => {
  it("never shows a tooltip when the caller already names the text", () => {
    act(() =>
      root.render(
        withTooltip(
          <TruncatedText data-testid="txt" noTooltip>
            a-very-long-workspace-name
          </TruncatedText>
        )
      )
    );
    const el = container.querySelector('[data-testid="txt"]') as HTMLSpanElement;
    setLayout(el, 400, 100);
    hover(el);
    expect(tooltipText()).toBeNull();
  });
});

describe("MiddleCutText (#6413)", () => {
  it("splits a long name into a head and a whole-word tail", () => {
    act(() =>
      root.render(
        <span data-testid="name">
          <MiddleCutText text="Production database replica in the Frankfurt datacenter" />
        </span>
      )
    );
    const el = container.querySelector('[data-testid="name"]')!;
    expect(el.querySelector(".ui-truncate__head")?.textContent).toBe(
      "Production database replica in the Frankfurt "
    );
    expect(el.querySelector(".ui-truncate__tail")?.textContent).toBe("datacenter");
  });

  it("renders a short name as plain text", () => {
    act(() => root.render(<span data-testid="name">{<MiddleCutText text="Dev" />}</span>));
    const el = container.querySelector('[data-testid="name"]')!;
    expect(el.innerHTML).toBe("Dev");
  });
});

describe("TruncatedText keepEnd: a dotted host in a tight label (#9067)", () => {
  const HOST = "ops@build-server-frankfurt-0d8db725.example.com";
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

  afterEach(() => vi.restoreAllMocks());

  async function renderHost(): Promise<HTMLSpanElement> {
    act(() =>
      root.render(
        withTooltip(
          <TruncatedText data-testid="txt" keepEnd={8}>
            {HOST}
          </TruncatedText>
        )
      )
    );
    await act(async () => {});
    return container.querySelector('[data-testid="txt"]') as HTMLSpanElement;
  }

  it("gives up the domain for its last label so the head keeps a readable start", async () => {
    // Room for 13 characters: `example.com` would leave the head `o…`.
    layout(13);
    const el = await renderHost();
    expect(el.querySelector(".ui-truncate__tail")?.textContent).toBe("com");
    expect(el.querySelector(".ui-truncate__head")?.textContent).toBe(
      "ops@build-server-frankfurt-0d8db725.example."
    );
    expect(el.textContent).toBe(HOST);
  });

  it("keeps the whole domain when the label has room for it and a readable head", async () => {
    layout(20);
    const el = await renderHost();
    expect(el.querySelector(".ui-truncate__tail")?.textContent).toBe("example.com");
  });

  it("still names the full host in its tooltip", async () => {
    layout(13);
    const el = await renderHost();
    expect(el.querySelector(".ui-truncate__tail")?.textContent).toBe("com");
    // Armed on hover, the tooltip wraps the label: find its head again.
    const head = () => container.querySelector(".ui-truncate__head") as HTMLElement;
    hover(head());
    act(() => {
      head().dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(tooltipText()).toContain(HOST);
  });
});
