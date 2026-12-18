import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Modal, useModalBody, useModalPortalContainer } from "./Modal";
import { resetImeCompositionTrackerForTests } from "../../utils/imeComposition";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

describe("Modal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("does not render content when closed", () => {
    render(
      <Modal data-testid="modal" open={false} onOpenChange={() => {}} title="Delete connection">
        <p>Body</p>
      </Modal>
    );
    expect(document.querySelector('[data-testid="modal"]')).toBeNull();
  });

  it("renders content, title, and body into a portal when open", () => {
    render(
      <Modal data-testid="modal" open onOpenChange={() => {}} title="Delete connection">
        <p>Are you sure?</p>
      </Modal>
    );
    const content = document.querySelector('[data-testid="modal"]');
    expect(content).toBeTruthy();
    expect(content!.classList.contains("ui-modal")).toBe(true);
    expect(content!.textContent).toContain("Delete connection");
    expect(content!.textContent).toContain("Are you sure?");
  });

  it("derives a `<testid>-overlay` testid for the scrim (#4010)", () => {
    render(
      <Modal data-testid="modal" open onOpenChange={() => {}} title="Pick">
        <p>Body</p>
      </Modal>
    );
    expect(document.querySelector('[data-testid="modal-overlay"]')).not.toBeNull();
  });

  it("renders a footer when provided", () => {
    render(
      <Modal
        data-testid="modal"
        open
        onOpenChange={() => {}}
        title="Delete"
        footer={<button data-testid="modal-confirm">Delete</button>}
      >
        <p>Body</p>
      </Modal>
    );
    expect(document.querySelector('[data-testid="modal-confirm"]')).toBeTruthy();
  });

  it("applies the lg size class only when size='lg'", () => {
    render(
      <Modal data-testid="modal" open onOpenChange={() => {}} title="Wide" size="lg">
        <p>Body</p>
      </Modal>
    );
    expect(
      document.querySelector('[data-testid="modal"]')!.classList.contains("ui-modal--lg")
    ).toBe(true);
  });

  describe("vertical anchor (#6973)", () => {
    const classesFor = (props: Partial<React.ComponentProps<typeof Modal>>) => {
      render(
        <Modal data-testid="modal" open onOpenChange={() => {}} title="Search" {...props}>
          <p>Body</p>
        </Modal>
      );
      return document.querySelector('[data-testid="modal"]')!.className;
    };

    it("is centred by default", () => {
      expect(classesFor({})).toBe("ui-modal");
    });

    it("pins the top edge with anchor='top', alongside a size class", () => {
      expect(classesFor({ anchor: "top", size: "lg" })).toBe("ui-modal ui-modal--lg ui-modal--top");
    });

    it("ignores anchor='top' for the full-window size", () => {
      expect(classesFor({ anchor: "top", size: "full" })).toBe("ui-modal ui-modal--full");
    });
  });

  describe("full-size variant and head slots (#4329)", () => {
    it("applies the full size class when size='full'", () => {
      render(
        <Modal data-testid="modal" open onOpenChange={() => {}} title="Zoom" size="full">
          <p>Body</p>
        </Modal>
      );
      const content = document.querySelector('[data-testid="modal"]')!;
      expect(content.classList.contains("ui-modal--full")).toBe(true);
      expect(content.classList.contains("ui-modal--lg")).toBe(false);
    });

    it("renders headExtra in the head, before the close button", () => {
      render(
        <Modal
          data-testid="modal"
          open
          onOpenChange={() => {}}
          title="Zoom"
          headExtra={<span data-testid="head-extra">hint</span>}
        >
          <p>Body</p>
        </Modal>
      );
      const extra = document.querySelector('[data-testid="head-extra"]')!;
      const close = document.querySelector('[data-testid="modal-close"]')!;
      expect(extra.closest(".ui-modal__head")).not.toBeNull();
      expect(extra.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("lets the title portal into the dialog too", () => {
      let received: HTMLElement | null = null;
      function Probe() {
        received = useModalPortalContainer();
        return <>Title</>;
      }
      render(
        <Modal data-testid="modal" open onOpenChange={() => {}} title={<Probe />}>
          <p>Body</p>
        </Modal>
      );
      expect(received).toBe(document.querySelector('[data-testid="modal"]'));
    });

    it("gives content in the body its body node, the head and footer none (#8098)", () => {
      const seen: Record<string, HTMLElement | null> = {};
      function Probe({ at }: { at: string }) {
        seen[at] = useModalBody();
        return <>{at}</>;
      }
      render(
        <Modal
          data-testid="modal"
          open
          onOpenChange={() => {}}
          title={<Probe at="head" />}
          footer={<Probe at="foot" />}
        >
          <Probe at="body" />
        </Modal>
      );
      expect(seen.body).toBe(document.querySelector(".ui-modal__body"));
      expect(seen.head).toBeNull();
      expect(seen.foot).toBeNull();
    });

    it("forwards Escape to onEscapeKeyDown, which can keep the modal open", () => {
      const onOpenChange = vi.fn();
      const onEscapeKeyDown = vi.fn((e: KeyboardEvent) => e.preventDefault());
      render(
        <Modal
          data-testid="modal"
          open
          onOpenChange={onOpenChange}
          title="Zoom"
          onEscapeKeyDown={onEscapeKeyDown}
        >
          <input data-testid="modal-input" />
        </Modal>
      );
      const input = document.querySelector('[data-testid="modal-input"]') as HTMLElement;
      act(() => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
        );
      });
      expect(onEscapeKeyDown).toHaveBeenCalledOnce();
      expect(onOpenChange).not.toHaveBeenCalled();
    });
  });

  it("exposes its content node as a portal container to descendants (#1868)", () => {
    let received: HTMLElement | null = null;
    function Probe() {
      received = useModalPortalContainer();
      return null;
    }
    render(
      <Modal data-testid="modal" open onOpenChange={() => {}} title="Editor">
        <Probe />
      </Modal>
    );
    // Descendants must receive the dialog's content element so they can portal
    // menus/selects inside it (where pointer-events are enabled), not into
    // document.body (which the modal disables) — see #1868.
    const content = document.querySelector('[data-testid="modal"]');
    expect(received).toBe(content);
  });

  it("returns null from useModalPortalContainer outside any modal", () => {
    let received: HTMLElement | null = document.body;
    function Probe() {
      received = useModalPortalContainer();
      return null;
    }
    render(<Probe />);
    // No modal ancestor → null, so callers fall back to Radix's default body.
    expect(received).toBeNull();
  });

  it("calls onOpenChange(false) when the built-in close button is clicked", () => {
    const onOpenChange = vi.fn();
    render(
      <Modal data-testid="modal" open onOpenChange={onOpenChange} title="Delete">
        <p>Body</p>
      </Modal>
    );
    act(() => (document.querySelector('[data-testid="modal-close"]') as HTMLElement).click());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  describe("default initial focus (#5550)", () => {
    function renderModal(body: React.ReactNode, footer?: React.ReactNode) {
      render(
        <Modal data-testid="modal" open onOpenChange={() => {}} title="Pick" footer={footer}>
          {body}
        </Modal>
      );
    }
    const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`);

    it("skips disabled and tabindex=-1 body controls", () => {
      renderModal(
        <>
          <button type="button" disabled data-testid="disabled">
            Off
          </button>
          <button type="button" tabIndex={-1} data-testid="untabbable">
            Skip
          </button>
          <input data-testid="field" />
        </>
      );
      expect(document.activeElement).toBe(byTestId("field"));
    });

    it("falls back to the first footer action when the body has nothing to focus", () => {
      renderModal(
        <p>Are you sure?</p>,
        <>
          <button type="button" data-testid="cancel">
            Cancel
          </button>
          <button type="button" data-testid="ok">
            OK
          </button>
        </>
      );
      expect(document.activeElement).toBe(byTestId("cancel"));
    });

    it("lands on the X only when nothing else can take focus", () => {
      renderModal(<p>Just text</p>);
      expect(document.activeElement).toBe(byTestId("modal-close"));
    });
  });

  describe("initialFocusRef (#4332)", () => {
    /** A trigger that opens the modal; the modal's field is not its first tabbable. */
    function Harness({ withRef }: { withRef: boolean }) {
      const [open, setOpen] = React.useState(false);
      const fieldRef = React.useRef<HTMLInputElement>(null);
      return (
        <>
          <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>
            Open
          </button>
          {open ? (
            <Modal
              data-testid="modal"
              open
              onOpenChange={setOpen}
              title="Pick"
              initialFocusRef={withRef ? fieldRef : undefined}
            >
              <input ref={fieldRef} data-testid="modal-field" />
            </Modal>
          ) : null}
        </>
      );
    }

    function openFromTrigger(withRef: boolean): HTMLButtonElement {
      render(<Harness withRef={withRef} />);
      const trigger = document.querySelector<HTMLButtonElement>('[data-testid="trigger"]')!;
      act(() => trigger.focus());
      act(() => trigger.click());
      return trigger;
    }

    it("focuses the given element on open instead of the first tabbable (the X)", () => {
      openFromTrigger(true);
      expect(document.activeElement).toBe(document.querySelector('[data-testid="modal-field"]'));
    });

    it("without it, focuses the first tabbable in the body — never the X (#5550)", () => {
      openFromTrigger(false);
      expect(document.activeElement).toBe(document.querySelector('[data-testid="modal-field"]'));
    });

    it("still returns focus to the trigger once the modal closes and unmounts", async () => {
      const trigger = openFromTrigger(true);
      act(() => (document.querySelector('[data-testid="modal-close"]') as HTMLElement).click());
      expect(document.querySelector('[data-testid="modal"]')).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(document.activeElement).toBe(trigger);
    });

    it("returns focus to the opener when the modal stays mounted with open={false}", async () => {
      function Mounted() {
        const [open, setOpen] = React.useState(false);
        return (
          <>
            <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>
              Open
            </button>
            <Modal data-testid="modal" open={open} onOpenChange={setOpen} title="Pick">
              <input data-testid="modal-field" />
            </Modal>
          </>
        );
      }
      render(<Mounted />);
      const trigger = document.querySelector<HTMLButtonElement>('[data-testid="trigger"]')!;
      act(() => trigger.focus());
      act(() => trigger.click());
      act(() => (document.querySelector('[data-testid="modal-close"]') as HTMLElement).click());
      expect(document.querySelector('[data-testid="modal"]')).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(document.activeElement).toBe(trigger);
    });

    it("does not pull focus back from an element that claimed it on close", async () => {
      openFromTrigger(true);
      const elsewhere = document.createElement("input");
      document.body.appendChild(elsewhere);
      try {
        act(() => (document.querySelector('[data-testid="modal-close"]') as HTMLElement).click());
        act(() => elsewhere.focus());
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(document.activeElement).toBe(elsewhere);
      } finally {
        elsewhere.remove();
      }
    });
  });

  describe("IME composition (#3767)", () => {
    function openWithInput(onOpenChange: (open: boolean) => void): HTMLInputElement {
      render(
        <Modal data-testid="modal" open onOpenChange={onOpenChange} title="Rename">
          <input data-testid="modal-input" type="text" />
        </Modal>
      );
      return document.querySelector<HTMLInputElement>('[data-testid="modal-input"]')!;
    }

    function fire(el: HTMLElement, ev: Event) {
      act(() => {
        el.dispatchEvent(ev);
      });
    }

    function escape(isComposing: boolean, keyCode = 0): KeyboardEvent {
      return new KeyboardEvent("keydown", {
        key: "Escape",
        isComposing,
        keyCode,
        bubbles: true,
        cancelable: true,
      });
    }

    beforeEach(() => resetImeCompositionTrackerForTests());
    afterEach(() => resetImeCompositionTrackerForTests());

    it("Escape during composition keeps the dialog open", () => {
      const onOpenChange = vi.fn();
      const el = openWithInput(onOpenChange);
      fire(el, new CompositionEvent("compositionstart", { data: "", bubbles: true }));
      fire(el, escape(true));
      fire(el, escape(false, 229));
      expect(onOpenChange).not.toHaveBeenCalled();
    });

    it("Escape right after compositionend (WebKit order) keeps the dialog open", () => {
      const onOpenChange = vi.fn();
      const el = openWithInput(onOpenChange);
      fire(el, new CompositionEvent("compositionstart", { data: "", bubbles: true }));
      fire(el, new CompositionEvent("compositionend", { data: "", bubbles: true }));
      fire(el, escape(false));
      expect(onOpenChange).not.toHaveBeenCalled();
    });

    it("does not forward composition Enter keys to the onKeyDown handler", () => {
      const onKeyDown = vi.fn();
      render(
        <Modal
          data-testid="modal"
          open
          onOpenChange={() => {}}
          title="Rename"
          onKeyDown={onKeyDown}
        >
          <input data-testid="modal-input" type="text" />
        </Modal>
      );
      const el = document.querySelector<HTMLInputElement>('[data-testid="modal-input"]')!;
      const enter = (init: KeyboardEventInit) =>
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init });
      fire(el, new CompositionEvent("compositionstart", { data: "", bubbles: true }));
      fire(el, enter({ isComposing: true }));
      fire(el, new CompositionEvent("compositionend", { data: "日本語", bubbles: true }));
      fire(el, enter({ keyCode: 229 }));
      expect(onKeyDown).not.toHaveBeenCalled();
      fire(el, enter({}));
      expect(onKeyDown).toHaveBeenCalledTimes(1);
    });

    it("a normal Escape still closes the dialog", () => {
      const onOpenChange = vi.fn();
      const el = openWithInput(onOpenChange);
      fire(el, escape(false));
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });
});
